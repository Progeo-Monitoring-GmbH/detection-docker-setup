/**
 * The SVG marks and tooltips of LageplanZoneOverlay: segments, dm bands,
 * lines with their sensor dots, labels, highlights and suspicion rings. All
 * sizes follow `unit` (the shown part's shorter side), so they keep their
 * size on screen at any zoom.
 */
import type { MouseEvent } from 'react';
import { alarmHeatColor } from '../../main/alarmUtils';
import CursorTooltip, { TooltipRow } from '../ui/CursorTooltip';
import SensorTooltip from './SensorTooltip';
import type { SuspicionPlanMarker } from './SuspicionMarkers';
import { DISABLED_SENSOR_FILL } from './disabledSensors';
import { childTestId, repeatedTestId } from '../../testIds';
import {
  convexHull,
  highestPoint,
  type Hover,
  type HoverTarget,
  isBand,
  isOverThreshold,
  type LageplanOverlayMode,
  type LageplanZonePoint,
  OVER_THRESHOLD_COLOR,
  pointColor,
  segmentPadding,
  sensorTooltipName,
  type ZoneGroup,
} from './lageplanZoneModel';

const SEGMENT_OPACITY = 0.55;

/** How the overlay draws: its mode, scale, plan coordinates and handlers. */
export type ZoneDraw = {
  mode: LageplanOverlayMode;
  /** The shown part's shorter side (plan units). */
  unit: number;
  markerRadius: number;
  showDots: boolean;
  showLabels: boolean;
  /** A fraction of the plan image -> plan units. */
  fractionToView: (fraction: [number, number]) => [number, number];
  /** A normalized position, aligned like the points -> plan units. */
  alignedToView: (position: [number, number]) => [number, number];
  /** A point (aligned) -> plan units. */
  toView: (point: LageplanZonePoint) => [number, number];
  /** The end of a point's dm band (aligned) -> plan units. */
  endToView: (point: LageplanZonePoint) => [number, number] | null;
  /** data-testid of a sensor part ("point", "line", ...). */
  zoneId: (part: string) => string | undefined;
  hoverAt: (event: MouseEvent, target: HoverTarget) => void;
  clearHover: () => void;
  /** The click handler of a sensor (none without onPointClick). */
  clickProps: (point: LageplanZonePoint) => { onClick?: () => void };
};

const groupHover = (group: ZoneGroup, draw: ZoneDraw) => ({
  style: { cursor: 'pointer' },
  onMouseMove: (event: MouseEvent) => draw.hoverAt(event, { group }),
  onMouseLeave: draw.clearHover,
});

/** The segments view's areas (nothing in the other views). */
export const ZoneSegments = ({
  groups,
  points,
  planUnit,
  draw,
}: {
  groups: ZoneGroup[];
  points: LageplanZonePoint[];
  /** The plan image's shorter side. */
  planUnit: number;
  draw: ZoneDraw;
}) => {
  if (draw.mode !== 'segments') {
    return null;
  }
  // Half the typical sensor spacing: how far a segment reaches beyond its
  // outermost sensors, so neighbouring sensors' areas meet.
  const pad = segmentPadding(points.map(draw.toView), planUnit);
  return groups.map((group) => <ZoneSegment key={group.key} group={group} pad={pad} draw={draw} />);
};

/** A segment: its measuring field's outline, or the area around its sensors
 * (`pad`: how far it reaches beyond the outermost ones). */
const ZoneSegment = ({ group, pad, draw }: { group: ZoneGroup; pad: number; draw: ZoneDraw }) => {
  const { unit, zoneId } = draw;
  const shape = group.points.find((point) => point.shape?.length)?.shape;
  if (shape) {
    // A measuring field read from the plan (mx-va): its own outline.
    const outline = `M ${shape.map((corner) => draw.fractionToView(corner).join(' ')).join(' L ')} Z`;
    return (
      <g
        opacity={SEGMENT_OPACITY}
        data-testid={zoneId('segment')}
        data-test-key={group.key}
        data-field="true"
        {...groupHover(group, draw)}
      >
        <path
          d={outline}
          fill={group.color}
          stroke={group.isOver ? OVER_THRESHOLD_COLOR : group.color}
          strokeWidth={(group.isOver ? 0.008 : 0.003) * unit}
          strokeLinejoin="round"
        />
      </g>
    );
  }
  const hull = convexHull(group.points.map(draw.toView));
  const path = `M ${hull.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
  const width = 2 * pad;
  return (
    // The hull, stroked as wide as the padding with round joins: the
    // group's area grown evenly around its outermost sensors.
    <g
      opacity={SEGMENT_OPACITY}
      data-testid={zoneId('segment')}
      data-test-key={group.key}
      {...groupHover(group, draw)}
    >
      {group.isOver && (
        <path
          d={path}
          fill={OVER_THRESHOLD_COLOR}
          stroke={OVER_THRESHOLD_COLOR}
          strokeWidth={width + 0.012 * unit}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      <path
        d={path}
        fill={group.color}
        stroke={group.color}
        strokeWidth={width}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </g>
  );
};

/** A smartex® dm sensor: its band line, coloured by its value, red-rimmed above the threshold. */
const ZoneBand = ({ point, color, draw }: { point: LageplanZonePoint; color: string; draw: ZoneDraw }) => {
  const { unit } = draw;
  const [x1, y1] = draw.toView(point);
  const [x2, y2] = draw.endToView(point) as [number, number];
  return (
    <g>
      {isOverThreshold(point) && (
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={OVER_THRESHOLD_COLOR}
          strokeWidth={0.013 * unit}
          strokeLinecap="round"
        />
      )}
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={color}
        strokeWidth={0.007 * unit}
        strokeLinecap="round"
      />
      {/* Wider invisible hit area for hovering the band. */}
      <line
        data-testid={draw.zoneId('band')}
        data-test-key={point.pos}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke="transparent"
        strokeWidth={0.025 * unit}
        className="lageplan-zone-hit"
        onMouseMove={(event) => draw.hoverAt(event, { point })}
        onMouseLeave={draw.clearHover}
        {...draw.clickProps(point)}
      />
    </g>
  );
};

/** A sensor's dot, its name (points view) and its hit area. `asLine`: one
 * sensor of a line - hovering it shows the line's group. */
const ZonePointMark = ({
  point,
  group,
  asLine,
  draw,
}: {
  point: LageplanZonePoint;
  group: ZoneGroup;
  asLine: boolean;
  draw: ZoneDraw;
}) => {
  const { unit, markerRadius } = draw;
  const [cx, cy] = draw.toView(point);
  // A line is one sensor run: its strongest reading colours
  // every dot, and all of them turn red with it.
  const over = asLine ? group.isOver : isOverThreshold(point);
  const fill = asLine ? group.color : pointColor(point);
  return (
    <g>
      {draw.showDots && (
        <circle
          cx={cx}
          cy={cy}
          r={markerRadius}
          fill={fill}
          stroke={over ? OVER_THRESHOLD_COLOR : '#ffffff'}
          strokeWidth={(over ? 0.005 : 0.003) * unit}
          className="lageplan-zone-dot"
        />
      )}
      {draw.showLabels && draw.mode === 'points' && point.name && (
        <text
          x={cx + markerRadius * 1.6}
          y={cy + 0.008 * unit}
          fontSize={0.022 * unit}
          fill="var(--progeo-blue)"
          className="lageplan-zone-label"
          style={{ strokeWidth: 0.005 * unit }}
        >
          {point.name}
        </text>
      )}
      {/* The hit area stays with the dots hidden: hover and click still work. */}
      <circle
        data-testid={draw.zoneId('point')}
        data-test-key={point.pos}
        cx={cx}
        cy={cy}
        r={Math.max(0.022 * unit, markerRadius * 1.5)}
        fill="transparent"
        className="lageplan-zone-point"
        onMouseMove={(event) => draw.hoverAt(event, asLine ? { group } : { point })}
        onMouseLeave={draw.clearHover}
        {...draw.clickProps(point)}
      />
    </g>
  );
};

/** A group's marks: a dm band, or its sensors (joined by a line in the lines view) with its label. */
export const ZoneGroupMarks = ({ group, draw }: { group: ZoneGroup; draw: ZoneDraw }) => {
  const { mode, unit } = draw;
  if (isBand(group, mode)) {
    return <ZoneBand point={group.points[0]} color={group.color} draw={draw} />;
  }
  const asLine = mode === 'lines' && group.points.length > 1;
  const coords = group.points.map((point) => draw.toView(point).join(',')).join(' ');
  return (
    <g>
      {asLine && (
        <>
          <polyline
            points={coords}
            fill="none"
            stroke={group.color}
            strokeWidth={0.008 * unit}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Wider invisible hit area for hovering the line. */}
          <polyline
            data-testid={draw.zoneId('line')}
            data-test-key={group.key}
            points={coords}
            fill="none"
            stroke="transparent"
            strokeWidth={0.03 * unit}
            className="lageplan-zone-hit"
            onMouseMove={(event) => draw.hoverAt(event, { group })}
            onMouseLeave={draw.clearHover}
          />
        </>
      )}
      {group.points.map((point) => (
        <ZonePointMark key={point.pos} point={point} group={group} asLine={asLine} draw={draw} />
      ))}
      {draw.showLabels && mode !== 'points' && group.label && (
        <GroupLabel group={group} mode={mode} toView={draw.toView} unit={unit} />
      )}
    </g>
  );
};

/** A line's label above its first sensor, a segment's in its middle. */
const GroupLabel = ({
  group,
  mode,
  toView,
  unit,
}: {
  group: ZoneGroup;
  mode: LageplanOverlayMode;
  toView: (point: LageplanZonePoint) => [number, number];
  unit: number;
}) => {
  const positions = group.points.map(toView);
  const [x, y] =
    mode === 'segments'
      ? [
          positions.reduce((sum, [px]) => sum + px, 0) / positions.length,
          positions.reduce((sum, [, py]) => sum + py, 0) / positions.length -
            0.025 * unit,
        ]
      : [positions[0][0], positions[0][1] - 0.02 * unit];
  return (
    <text
      x={x}
      y={y}
      fontSize={0.028 * unit}
      fill="var(--progeo-blue)"
      textAnchor="middle"
      className="lageplan-zone-label"
      style={{ strokeWidth: 0.006 * unit }}
    >
      {group.label}
    </text>
  );
};

/** The computed suspicion points (their x/y are those of the sensors); the
 * one pointed out (its id) gets a highlight border. */
export const ZoneSuspicions = ({
  suspicions,
  highlighted,
  draw,
}: {
  suspicions: SuspicionPlanMarker[] | undefined;
  highlighted: string | null;
  draw: ZoneDraw;
}) =>
  suspicions?.map((marker) => {
    if (marker.segments?.length && marker.badge) {
      return (
        <ZoneSuspicionSegments
          key={marker.id}
          marker={marker}
          highlighted={marker.id === highlighted}
          draw={draw}
        />
      );
    }
    return Number.isFinite(marker.x) && Number.isFinite(marker.y) ? (
      <ZoneSuspicion
        key={marker.id}
        marker={marker}
        highlighted={marker.id === highlighted}
        at={draw.alignedToView([marker.x, marker.y])}
        unit={draw.unit}
      />
    ) : null;
  });

/** smartex® mx-va / mx-al (no computed position): the point's segments
 * over the threshold outlined in its state's colour, its letter on a
 * badge in the middle of the strongest one. */
const ZoneSuspicionSegments = ({
  marker,
  highlighted,
  draw,
}: {
  marker: SuspicionPlanMarker;
  highlighted: boolean;
  draw: ZoneDraw;
}) => {
  const { unit } = draw;
  const [cx, cy] = draw.fractionToView(marker.badge as [number, number]);
  const radius = 0.024 * unit;
  return (
    <g
      className={`lageplan-zone-suspicion lageplan-zone-suspicion--${marker.state}${
        highlighted ? ' is-highlighted' : ''
      }`}
      aria-hidden="true"
      {...repeatedTestId('suspicion-marker', marker.id)}
    >
      {marker.segments?.map((outline, index) => (
        <path
          // The outlines keep their order (strongest first) while shown.
          key={`${marker.id}-${index}`}
          className="lageplan-zone-suspicion-segment"
          d={`M ${outline.map((corner) => draw.fractionToView(corner).join(' ')).join(' L ')} Z`}
          strokeWidth={(highlighted ? 0.011 : 0.008) * unit}
          {...repeatedTestId('suspicion-segment', `${marker.id}-${index}`)}
        />
      ))}
      <circle
        className="lageplan-zone-suspicion-badge"
        cx={cx}
        cy={cy}
        r={radius}
        strokeWidth={0.005 * unit}
      />
      <text
        x={cx}
        y={cy}
        fontSize={0.024 * unit}
        textAnchor="middle"
        dominantBaseline="central"
        className="lageplan-zone-suspicion-label"
        style={{ strokeWidth: 0.003 * unit }}
      >
        {marker.label}
      </text>
    </g>
  );
};

/** A computed suspicion point: a lettered ring, coloured by its state - its
 * size (like the markers and labels) stays the same on screen at any zoom. */
const ZoneSuspicion = ({
  marker,
  highlighted = false,
  at: [cx, cy],
  unit,
}: {
  marker: SuspicionPlanMarker;
  /** Pointed out (its lane or panel entry hovered): a highlight border. */
  highlighted?: boolean;
  at: [number, number];
  unit: number;
}) => {
  // 0.022 .. 0.038 of the shown part's shorter side: weakest .. strongest.
  const radius = (0.022 + 0.016 * Math.max(0, Math.min(1, marker.strength))) * unit;
  return (
    <g
      className={`lageplan-zone-suspicion lageplan-zone-suspicion--${marker.state}`}
      aria-hidden="true"
      {...repeatedTestId('suspicion-marker', marker.id)}
    >
      {highlighted && (
        <circle
          className="lageplan-zone-suspicion-highlight"
          cx={cx}
          cy={cy}
          r={radius + 0.009 * unit}
          strokeWidth={0.006 * unit}
        />
      )}
      <circle cx={cx} cy={cy} r={radius} strokeWidth={0.006 * unit} />
      <text
        x={cx}
        y={cy}
        fontSize={0.022 * unit}
        textAnchor="middle"
        dominantBaseline="central"
        className="lageplan-zone-suspicion-label"
        style={{ strokeWidth: 0.004 * unit }}
      >
        {marker.label}
      </text>
    </g>
  );
};

/** The sensor pointed out from outside (or the selected one, by its
 * class): a ring around it, or along its dm band; none without a sensor. */
export const ZoneHighlight = ({
  point,
  radius,
  draw,
  className = 'lageplan-zone-highlight',
  testId,
}: {
  point: LageplanZonePoint | null;
  radius: number;
  draw: ZoneDraw;
  className?: string;
  testId?: string;
}) => {
  if (!point) {
    return null;
  }
  const from = draw.toView(point);
  const to = draw.endToView(point);
  return to ? (
    <line
      className={className}
      data-testid={testId}
      data-test-key={point.pos}
      x1={from[0]}
      y1={from[1]}
      x2={to[0]}
      y2={to[1]}
      strokeWidth={0.02 * draw.unit}
      strokeLinecap="round"
    />
  ) : (
    <circle
      className={className}
      data-testid={testId}
      data-test-key={point.pos}
      cx={from[0]}
      cy={from[1]}
      r={radius}
      strokeWidth={0.006 * draw.unit}
    />
  );
};

/** The tooltip of what is hovered: a sensor's values or a zone's. */
export const ZoneHoverTooltip = ({
  hover,
  mode,
  testId,
}: {
  hover: Hover | null;
  mode: LageplanOverlayMode;
  testId: string;
}) => {
  if (hover?.kind === 'point') {
    const { point } = hover;
    return (
      <SensorTooltip
        sensorPos={point.pos}
        name={sensorTooltipName(point, mode)}
        meters={point.meters ?? null}
        value={point.value ?? Number.NaN}
        threshold={point.threshold}
        disabled={Boolean(point.disabled)}
        cursorX={hover.cursorX}
        cursorY={hover.cursorY}
        containerWidth={hover.width}
        containerHeight={hover.height}
        testId={childTestId(testId, 'sensor-tooltip')}
      />
    );
  }
  if (hover?.kind === 'zone') {
    return <ZoneTooltip hover={hover} group={hover.group} testId={childTestId(testId, 'zone-tooltip')} />;
  }
  return null;
};

/** The dot colour of a zone: its highest enabled sensor's (gray: all disabled). */
const zoneDotColor = (enabled: LageplanZonePoint[], highest: LageplanZonePoint | null, threshold: number | null) =>
  enabled.length
    ? alarmHeatColor({
        threshold,
        max_value: highest?.value ?? 0,
        max_values: [],
      })
    : DISABLED_SENSOR_FILL;

/** The zone of a hovered line or segment: its sensors and the highest current value. */
const ZoneTooltip = ({
  hover,
  group,
  testId,
}: {
  hover: Hover;
  group: ZoneGroup;
  testId?: string;
}) => {
  // Judged by its enabled sensors; a zone of disabled ones only is gray.
  const enabled = group.points.filter((point) => !point.disabled);
  const highest = highestPoint(enabled);
  const threshold = highest?.threshold ?? enabled[0]?.threshold ?? null;
  return (
    <CursorTooltip
      width={210}
      dotColor={zoneDotColor(enabled, highest, threshold)}
      title={group.label ?? `Sensor #${group.points[0].pos}`}
      cursorX={hover.cursorX}
      cursorY={hover.cursorY}
      containerWidth={hover.width}
      containerHeight={hover.height}
      testId={testId}
    >
      <TooltipRow label="Sensors">
        {group.points.map((point) => `#${point.pos}`).join(', ')}
      </TooltipRow>
      {highest && (
        <TooltipRow label="Highest">
          {Math.round((highest.value as number) * 100) / 100} (#{highest.pos})
        </TooltipRow>
      )}
      {threshold != null && (
        <TooltipRow label="Threshold">{threshold}</TooltipRow>
      )}
    </CursorTooltip>
  );
};
