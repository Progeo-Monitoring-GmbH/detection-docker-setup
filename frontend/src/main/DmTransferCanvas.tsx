import { type PointerEvent, type RefObject, useRef, useState } from 'react';
import { viewBoxAttribute } from '../components/device/planViewBox';
import { type usePlanViewBox, ZOOM_STEP } from '../components/device/usePlanViewBox';
import ZoomControls from '../components/device/ZoomControls';
import { WheelZoomHint } from '../components/ui/wheelZoom';
import { repeatedTestId } from '../testIds';
import { classNames } from './autoRepairView';
import { type BandLine, type BandProposal, type Fraction, type PlanSize } from './dmTransferBands';

/**
 * The plan of dm-Transfer with its bands (DmTransferEditor): zoomed and moved
 * like the other plans (usePlanViewBox: Ctrl + wheel, drag, two fingers,
 * buttons). Found bands are solid, guessed splits dashed, edited ones green,
 * loose pieces grey; every measure point is a ring (red without a band). The
 * selected band shows its ends as handles to drag.
 */

export type CanvasMode = 'select' | 'split' | 'join' | 'draw';

type PlanView = ReturnType<typeof usePlanViewBox>;

/** What a click or drag on the plan does - DmTransferEditor decides. */
export type CanvasPicks = {
  /** A line clicked at `at`. */
  onLine: (line: BandLine, at: Fraction) => void;
  /** A measure point's ring clicked. */
  onPoint: (sensor: number) => void;
  /** The plan clicked beside every line and point. */
  onPlan: (at: Fraction) => void;
  /** An end of a line dragged: the first move of a drag begins it (one undo step). */
  onDragBegin: () => void;
  onDragMove: (key: string, which: 'start' | 'end', to: Fraction, free: boolean) => void;
  onHighlight: (sensor: number | null) => void;
};

type CanvasProps = {
  src: string;
  size: PlanSize;
  view: PlanView;
  svgRef: RefObject<SVGSVGElement | null>;
  rows: Map<number, BandProposal>;
  lines: BandLine[];
  /** The selected line's key (its handles show). */
  selectedKey: string | null;
  selectedSensor: number | null;
  highlighted: number | null;
  mode: CanvasMode;
  /** Drawing: the band's first end, clicked already. */
  draft: Fraction | null;
  editable: boolean;
  picks: CanvasPicks;
};

/** The plan's cursor: grabbing while dragged, grab while zoomed in. */
const svgClassName = (view: PlanView, mode: CanvasMode) =>
  classNames(
    'dm-transfer-svg',
    `dm-transfer-svg--${mode}`,
    view.dragging && 'dm-transfer-svg--grabbing',
    !view.dragging && view.zoomed && 'dm-transfer-svg--grab',
  );

/** The pointer's position on the plan (image fraction). */
const pointerAt = (view: PlanView, size: PlanSize, event: { clientX: number; clientY: number }): Fraction | null => {
  const at = view.toPlan(event.clientX, event.clientY);
  return at ? [at.x / size.width, at.y / size.height] : null;
};

/** The drag of a line's end: its pointer, and whether it moved yet (the undo step begins then). */
type EndDrag = {
  key: string;
  which: 'start' | 'end';
  pointerId: number;
  moved: boolean;
};

/** The draggable ends of the selected line: the start filled, the end hollow. */
const LineHandles = ({
  line,
  size,
  unit,
  view,
  picks,
}: {
  line: BandLine;
  size: PlanSize;
  unit: number;
  view: PlanView;
  picks: CanvasPicks;
}) => {
  const drag = useRef<EndDrag | null>(null);
  const handlers = (which: 'start' | 'end') => ({
    onPointerDown: (event: PointerEvent<SVGCircleElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      // The plan doesn't move under a handle.
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = {
        key: line.key,
        which,
        pointerId: event.pointerId,
        moved: false,
      };
    },
    onPointerMove: (event: PointerEvent<SVGCircleElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) {
        return;
      }
      event.stopPropagation();
      const at = pointerAt(view, size, event);
      if (!at) {
        return;
      }
      if (!current.moved) {
        current.moved = true;
        picks.onDragBegin();
      }
      picks.onDragMove(current.key, current.which, at, event.shiftKey);
    },
    onPointerUp: (event: PointerEvent<SVGCircleElement>) => {
      if (drag.current?.pointerId === event.pointerId) {
        drag.current = null;
      }
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  });
  return (
    <g className="dm-transfer-handles">
      {(['start', 'end'] as const).map((which) => {
        const [fx, fy] = line[which];
        return (
          <circle
            key={which}
            className={`dm-transfer-handle dm-transfer-handle--${which}`}
            cx={fx * size.width}
            cy={fy * size.height}
            r={7 * unit}
            strokeWidth={2.5 * unit}
            style={{ touchAction: 'none' }}
            {...repeatedTestId('dm-transfer-handle', which)}
            {...handlers(which)}
          >
            <title>{which === 'start' ? 'Band start - drag' : 'Band end - drag'} (Shift: freely)</title>
          </circle>
        );
      })}
    </g>
  );
};

/** A line: the band of a measure point (its number at the start once zoomed
 * in) or a loose piece. A wide invisible stroke makes it easy to hit. */
const PlanLine = ({
  line,
  row,
  size,
  unit,
  showLabel,
  selected,
  highlighted,
  view,
  picks,
}: {
  line: BandLine;
  row: BandProposal | undefined;
  size: PlanSize;
  unit: number;
  showLabel: boolean;
  selected: boolean;
  highlighted: boolean;
  view: PlanView;
  picks: CanvasPicks;
}) => {
  const [x1, y1] = [line.start[0] * size.width, line.start[1] * size.height];
  const [x2, y2] = [line.end[0] * size.width, line.end[1] * size.height];
  const status = row ? row.status : 'loose';
  return (
    <g
      className={classNames(
        'dm-transfer-band',
        `dm-transfer-band--${status}`,
        selected && 'dm-transfer-band--selected',
        highlighted && 'dm-transfer-band--highlighted',
      )}
      onClick={(event) => {
        event.stopPropagation();
        const at = pointerAt(view, size, event);
        if (!view.wasDragged() && at) {
          picks.onLine(line, at);
        }
      }}
      onMouseEnter={() => picks.onHighlight(line.sensor)}
      onMouseLeave={() => picks.onHighlight(null)}
      {...repeatedTestId('dm-transfer-line', line.key)}
    >
      <title>
        {row ? `Sensor ${row.sensor_order}${row.name ? ` · ${row.name}` : ''}` : 'Loose piece (not stored)'}
      </title>
      <line x1={x1} y1={y1} x2={x2} y2={y2} vectorEffect="non-scaling-stroke" />
      <line className="dm-transfer-band-hit" x1={x1} y1={y1} x2={x2} y2={y2} vectorEffect="non-scaling-stroke" />
      <circle cx={x1} cy={y1} r={3.5 * unit} />
      {row && showLabel && (
        <text x={x1 + 7 * unit} y={y1 - 7 * unit} fontSize={14 * unit} strokeWidth={3 * unit}>
          {row.sensor_order}
        </text>
      )}
    </g>
  );
};

/** The measure points as rings - red where the point has no band; clicked, the point is selected. */
const PointRings = ({
  rows,
  lines,
  size,
  unit,
  selectedSensor,
  view,
  picks,
}: {
  rows: Map<number, BandProposal>;
  lines: BandLine[];
  size: PlanSize;
  unit: number;
  selectedSensor: number | null;
  view: PlanView;
  picks: CanvasPicks;
}) => {
  const withLine = new Set(lines.map((line) => line.sensor));
  return (
    <g className="dm-transfer-points">
      {[...rows.values()].map((row) =>
        row.point ? (
          <circle
            key={row.id}
            className={classNames(
              'dm-transfer-point',
              !withLine.has(row.id) && 'dm-transfer-point--lonely',
              selectedSensor === row.id && 'dm-transfer-point--selected',
            )}
            cx={row.point[0] * size.width}
            cy={row.point[1] * size.height}
            r={6 * unit}
            strokeWidth={2 * unit}
            onClick={(event) => {
              event.stopPropagation();
              if (!view.wasDragged()) {
                picks.onPoint(row.id);
              }
            }}
            onMouseEnter={() => picks.onHighlight(row.id)}
            onMouseLeave={() => picks.onHighlight(null)}
            {...repeatedTestId('dm-transfer-point', row.id)}
          >
            <title>{`Measure point ${row.sensor_order}${withLine.has(row.id) ? '' : ' - no band'}`}</title>
          </circle>
        ) : null,
      )}
    </g>
  );
};

const DmTransferCanvas = ({
  src,
  size,
  view,
  svgRef,
  rows,
  lines,
  selectedKey,
  selectedSensor,
  highlighted,
  mode,
  draft,
  editable,
  picks,
}: CanvasProps) => {
  // Drawing: the band follows the pointer from its first end.
  const [cursor, setCursor] = useState<Fraction | null>(null);
  // Handles, dots and numbers keep their size on screen at every zoom.
  const unit = view.box.w / 1000;
  const selected = lines.find((line) => line.key === selectedKey) ?? null;
  // Numbers only once zoomed in - on the whole plan they would cover it.
  const showLabels = view.box.w < size.width / 2.5;
  return (
    <div
      className="dm-transfer-canvas"
      style={{ aspectRatio: `${size.width} / ${size.height}` }}
      data-testid="dm-transfer-preview"
    >
      <svg
        ref={svgRef}
        viewBox={viewBoxAttribute(view.box)}
        preserveAspectRatio="xMidYMid meet"
        className={svgClassName(view, mode)}
        style={{ touchAction: view.touchAction }}
        role="img"
        aria-label="Lageplan with the dm bands"
        data-testid="dm-transfer-plan"
        {...view.handlers}
        onPointerMove={(event) => {
          view.handlers.onPointerMove(event);
          if (draft) {
            setCursor(pointerAt(view, size, event));
          }
        }}
        onClick={(event) => {
          const at = pointerAt(view, size, event);
          if (!view.wasDragged() && at) {
            picks.onPlan(at);
          }
        }}
      >
        <image href={src} x={0} y={0} width={size.width} height={size.height} preserveAspectRatio="none" />
        {lines.map((line) => (
          <PlanLine
            key={line.key}
            line={line}
            row={line.sensor !== null ? rows.get(line.sensor) : undefined}
            size={size}
            unit={unit}
            showLabel={showLabels || line.key === selectedKey || line.sensor === highlighted}
            selected={line.key === selectedKey}
            highlighted={line.sensor !== null && line.sensor === highlighted}
            view={view}
            picks={picks}
          />
        ))}
        <PointRings
          rows={rows}
          lines={lines}
          size={size}
          unit={unit}
          selectedSensor={selectedSensor}
          view={view}
          picks={picks}
        />
        {draft && (
          <g className="dm-transfer-draft">
            {cursor && (
              <line
                x1={draft[0] * size.width}
                y1={draft[1] * size.height}
                x2={cursor[0] * size.width}
                y2={cursor[1] * size.height}
                vectorEffect="non-scaling-stroke"
              />
            )}
            <circle cx={draft[0] * size.width} cy={draft[1] * size.height} r={4 * unit} />
          </g>
        )}
        {selected && editable && mode === 'select' && (
          <LineHandles line={selected} size={size} unit={unit} view={view} picks={picks} />
        )}
      </svg>
      <WheelZoomHint visible={view.wheelHint} radius={10} testId="dm-transfer-wheel-hint" />
      <ZoomControls
        onZoomIn={() => view.zoomBy(ZOOM_STEP)}
        onZoomOut={() => view.zoomBy(1 / ZOOM_STEP)}
        onReset={view.reset}
        zoomOutDisabled={!view.zoomed}
        resetDisabled={!view.zoomed}
        testId="dm-transfer-zoom"
      />
    </div>
  );
};

export default DmTransferCanvas;
