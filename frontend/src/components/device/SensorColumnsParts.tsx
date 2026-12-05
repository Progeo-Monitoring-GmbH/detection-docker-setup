/**
 * Parts of the measurements' first plot (SensorColumnsPlot): the legend
 * and filter row, the y-axis with the "hide below" grip, the columns'
 * backgrounds, the filter band, the device dividers and a sensor's column.
 */
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../main/numberFormat';
import { snapped } from '../../main/thresholdMixer';
import { childTestId, repeatedTestId } from '../../testIds';
import PillButton from '../ui/kit/PillButton';
import PlotHelp from '../ui/PlotHelp';
import { DISABLED_SENSOR_FILL, DISABLED_SENSOR_STROKE } from './disabledSensors';
import type { columnSlots, SensorSpread } from './sensorColumns';
import {
  COLORS,
  currentValue,
  format,
  GUTTER,
  levelDigitsOf,
  PLOT_H,
  PLOT_TOP,
  SVG_H,
  type Current,
  type dividersOf,
  type Part,
} from './sensorColumnsPlotMath';

/** The plot's y scale: the value at a height and back, its range and snap step. */
export type YScale = {
  toY: (value: number) => number;
  /** The level (snapped, not below 0) at a height of the gutter. */
  levelAt: (y: number) => number;
  high: number;
  step: number;
  ticks: number[];
  tickDigits: number;
};

const Swatch = ({ className, color }: { className?: string; color?: string }) => (
  <span className={`sensor-columns-swatch ${className ?? ''}`} style={color ? { background: color } : undefined} />
);

/** A legend entry: switches a part of the columns on and off. */
const LegendEntry = ({
  part,
  label,
  swatch,
  parts,
  onToggle,
  testId,
}: {
  part: Part;
  label: string;
  swatch: ReactNode;
  parts: ReadonlySet<Part>;
  onToggle: (part: Part) => void;
  testId: string;
}) => (
  <button
    type="button"
    className={`sensor-columns-legend-item${parts.has(part) ? '' : ' sensor-columns-legend-item--off'}`}
    aria-pressed={parts.has(part)}
    onClick={() => onToggle(part)}
    {...repeatedTestId(`${testId}-legend`, part)}
  >
    {swatch}
    {label}
  </button>
);

/** The legend (switching the parts) and the filter's state, left-aligned
 * with the text above; "Show all" and "Reset zoom" while they matter. */
export const ColumnsToolbar = ({
  parts,
  onToggle,
  withCurrent,
  withMasks,
  level,
  hidden,
  count,
  onShowAll,
  zoomed,
  onZoomReset,
  testId,
}: {
  parts: ReadonlySet<Part>;
  onToggle: (part: Part) => void;
  withCurrent: boolean;
  withMasks: boolean;
  /** The "hide below" level - 0: nothing hidden. */
  level: number;
  /** The sensors it hides, of `count`. */
  hidden: number;
  count: number;
  onShowAll: () => void;
  zoomed: boolean;
  onZoomReset: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const entry = { parts, onToggle, testId };
  return (
    <div className="sensor-columns-toolbar">
      <div className="sensor-columns-legend" data-testid={childTestId(testId, 'legend')}>
        <LegendEntry {...entry} part="minmax" label={t('measurement_compare_min_max_label')} swatch={<Swatch className="sensor-columns-swatch--whisker" />} />
        <LegendEntry {...entry} part="sigma" label={t('measurement_compare_deviation_label')} swatch={<Swatch color={COLORS.sigma} />} />
        <LegendEntry {...entry} part="mean" label={t('measurement_compare_mean_label')} swatch={<Swatch className="sensor-columns-swatch--line" color={COLORS.mean} />} />
        {withCurrent && <LegendEntry {...entry} part="ep" label="EP" swatch={<Swatch color={COLORS.ep} />} />}
        {withCurrent && <LegendEntry {...entry} part="wp" label="WP" swatch={<Swatch color={COLORS.wp} />} />}
        {withCurrent && <LegendEntry {...entry} part="sum" label="WP + EP" swatch={<Swatch color={COLORS.sum} />} />}
        {withMasks && (
          <LegendEntry {...entry} part="masks" label={t('noise_profile_masks_legend')} swatch={<Swatch className="sensor-columns-swatch--outline" />} />
        )}
        <span className="sensor-columns-legend-static">
          <Swatch color={COLORS.threshold} />
          {t('measurement_compare_threshold_label')}
        </span>
      </div>
      <span className="sensor-columns-spacer" />
      <span className="sensor-columns-filter" data-testid={childTestId(testId, 'filter')}>
        {level > 0
          ? t('measurement_columns_hidden', { count: hidden, total: count, value: format(level) })
          : t('measurement_columns_filter_hint')}
      </span>
      {level > 0 && (
        <PillButton
          variant="ghost"
          label={t('measurement_columns_show_all')}
          onClick={onShowAll}
          testId={childTestId(testId, 'show-all')}
        />
      )}
      {zoomed && (
        <PillButton
          variant="ghost"
          label={t('measurement_columns_zoom_reset')}
          onClick={onZoomReset}
          testId={childTestId(testId, 'zoom-reset')}
        />
      )}
      <PlotHelp topic="by_sensor" testId={childTestId(testId, 'help')} />
    </div>
  );
};

/** The y-axis with the "hide below" grip - it stays put while the columns
 * scroll. Dragging the grip (or ↑/↓, Shift: by 10 steps) sets the level. */
export const ColumnsGutter = ({
  scale,
  level,
  onLevel,
  ratioScale,
  testId,
}: {
  scale: YScale;
  level: number;
  onLevel: (update: (level: number) => number) => void;
  ratioScale: boolean;
  testId: string;
}) => {
  const { t } = useTranslation();
  const [dragging, setDragging] = useState(false);
  const gutterRef = useRef<SVGSVGElement | null>(null);
  const { toY, step } = scale;
  const levelFromPointer = (event: PointerEvent<SVGElement>) => {
    const box = gutterRef.current?.getBoundingClientRect();
    if (box) {
      const at = scale.levelAt(event.clientY - box.top);
      onLevel(() => at);
    }
  };
  const onGripDown = (event: PointerEvent<SVGElement>) => {
    event.preventDefault();
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom / old browsers: the drag still works while over the grip.
    }
  };
  const onGripKey = (event: KeyboardEvent<SVGElement>) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const by = (event.shiftKey ? 10 : 1) * step;
      onLevel((value) => Math.max(0, snapped(value + (event.key === 'ArrowUp' ? by : -by), step)));
    }
  };
  const axisTitle = t('measurement_compare_absolute_delta_axis');
  return (
    <svg ref={gutterRef} width={GUTTER} height={SVG_H} className="sensor-columns-gutter">
      <text
        transform={`translate(12 ${PLOT_TOP + PLOT_H / 2}) rotate(-90)`}
        textAnchor="middle"
        fontSize={10.5}
        fill={COLORS.muted}
      >
        {ratioScale ? `${axisTitle} (${t('measurement_axis_ratio')})` : axisTitle}
      </text>
      {scale.ticks.map((tick) => (
        <text key={tick} x={GUTTER - 8} y={toY(tick) + 3} textAnchor="end" fontSize={11} fill={COLORS.muted}>
          {formatNumber(tick, scale.tickDigits)}
        </text>
      ))}
      <g
        role="slider"
        tabIndex={0}
        aria-label={t('measurement_columns_filter_hint')}
        aria-valuenow={level}
        aria-valuemin={0}
        aria-valuemax={Math.round(scale.high)}
        className={`sensor-columns-grip${dragging ? ' sensor-columns-grip--dragging' : ''}`}
        data-testid={childTestId(testId, 'grip')}
        onPointerDown={onGripDown}
        onPointerMove={(event) => dragging && levelFromPointer(event)}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onKeyDown={onGripKey}
      >
        <title>{t('measurement_columns_grip_title')}</title>
        <rect x={20} y={toY(level) - 8} width={GUTTER - 22} height={16} rx={8} fill={COLORS.filterLine} />
        <text x={20 + (GUTTER - 22) / 2} y={toY(level) + 3.5} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#fff">
          {formatNumber(level, levelDigitsOf(step))}
        </text>
      </g>
    </svg>
  );
};

/** Per column: its threshold area and, followed, its colour - behind everything. */
export const ColumnBackground = ({
  x,
  column,
  toY,
  threshold,
  selectedColor,
  hovered,
  pointedOut = false,
  testId,
}: {
  x: number;
  column: number;
  toY: (value: number) => number;
  threshold: number | null;
  /** Followed: the sensor's colour. */
  selectedColor: string | null;
  hovered: boolean;
  /** Pointed out from outside (a hovered measure event's sensor): an orange frame. */
  pointedOut?: boolean;
  testId: ReturnType<typeof repeatedTestId>;
}) => (
  <g>
    {threshold != null && (
      <rect x={x} y={toY(threshold)} width={column} height={toY(-threshold) - toY(threshold)} fill={COLORS.threshold} />
    )}
    {selectedColor != null && (
      <rect x={x} y={PLOT_TOP} width={column} height={PLOT_H} fill={selectedColor} opacity={0.16} {...testId} />
    )}
    {hovered && <rect x={x} y={PLOT_TOP} width={column} height={PLOT_H} fill={COLORS.hover} />}
    {pointedOut && (
      <rect
        x={x + 1}
        y={PLOT_TOP + 1}
        width={Math.max(column - 2, 1)}
        height={PLOT_H - 2}
        fill={COLORS.pointedOut}
        fillOpacity={0.14}
        stroke={COLORS.pointedOut}
        strokeWidth={2}
        {...repeatedTestId(`${testId['data-testid']}-pointed-out`, testId['data-test-key'])}
      />
    )}
  </g>
);

/** The "hide below" level: what lies inside ±it is too quiet to show. */
export const FilterBand = ({
  level,
  width,
  toY,
  testId,
}: {
  level: number;
  width: number;
  toY: (value: number) => number;
  testId: string;
}) =>
  level > 0 ? (
    <g data-testid={childTestId(testId, 'filter-band')}>
      <rect x={0} y={toY(level)} width={width} height={toY(-level) - toY(level)} fill={COLORS.filter} />
      {[level, -level].map((value) => (
        <line
          key={value}
          x1={0}
          x2={width}
          y1={toY(value)}
          y2={toY(value)}
          stroke={COLORS.filterLine}
          strokeDasharray="4 3"
        />
      ))}
    </g>
  ) : null;

/** Several devices: a divider (and its name) where each one's shown columns start. */
export const GroupDividers = ({ dividers, testId }: { dividers: ReturnType<typeof dividersOf>; testId: string }) => (
  <>
    {dividers.map(({ start, label, x }) => (
      <g key={`group-${start}`} className="sensor-columns-group" {...repeatedTestId(`${testId}-group`, start)}>
        {x > 0 && <line x1={x} x2={x} y1={PLOT_TOP} y2={PLOT_TOP + PLOT_H} />}
        <text x={x + 4} y={PLOT_TOP + 11}>
          {label}
        </text>
      </g>
    ))}
  </>
);

/** What a column is drawn with: its place, the scale and the parts shown. */
export type ColumnFrame = {
  column: number;
  toY: (value: number) => number;
  /** The bars' corner radius. */
  radius: number;
  parts: ReadonlySet<Part>;
  slots: ReturnType<typeof columnSlots>;
  spread: SensorSpread;
  current: Current | null;
  /** The masks shown - null when not. */
  masks: Current | null;
};

/** A sensor's spread over the period: whisker min - max, the middle 50 % as a box, the mean. */
const SpreadGlyph = ({
  frame,
  sensor,
  x,
  off,
}: {
  frame: ColumnFrame;
  sensor: number;
  x: number;
  off: boolean;
}) => {
  const { column, toY, parts, spread } = frame;
  if (!frame.slots.spread) {
    return null;
  }
  const [from, to] = frame.slots.spread;
  const at = (fraction: number) => x + fraction * column;
  const middle = at((from + to) / 2);
  const capHalf = Math.max(1.5, ((to - from) * column) / 4);
  const stroke = (color: string) => (off ? DISABLED_SENSOR_STROKE : color);
  return (
    <g data-part="spread">
      {parts.has('minmax') && (
        <g data-part="minmax" stroke={stroke(COLORS.whisker)} strokeWidth={1.5}>
          <line x1={middle} x2={middle} y1={toY(spread.max[sensor])} y2={toY(spread.min[sensor])} />
          <line x1={middle - capHalf} x2={middle + capHalf} y1={toY(spread.max[sensor])} y2={toY(spread.max[sensor])} />
          <line x1={middle - capHalf} x2={middle + capHalf} y1={toY(spread.min[sensor])} y2={toY(spread.min[sensor])} />
        </g>
      )}
      {parts.has('sigma') && (
        <rect
          data-part="sigma"
          x={at(from)}
          y={toY(spread.upper[sensor])}
          width={Math.max(1, (to - from) * column)}
          height={Math.max(1, toY(spread.lower[sensor]) - toY(spread.upper[sensor]))}
          rx={frame.radius}
          fill={off ? DISABLED_SENSOR_FILL : COLORS.sigma}
        />
      )}
      {parts.has('mean') && (
        <line
          data-part="mean"
          x1={at(from)}
          x2={at(to)}
          y1={toY(spread.mean[sensor])}
          y2={toY(spread.mean[sensor])}
          stroke={stroke(COLORS.mean)}
          strokeWidth={2.5}
        />
      )}
    </g>
  );
};

/** The slider's measurement of a sensor: a bar per series shown, with the
 * mask (EP / WP) outlined over it. */
const CurrentBars = ({
  frame,
  sensor,
  x,
  off,
}: {
  frame: ColumnFrame;
  sensor: number;
  x: number;
  off: boolean;
}) => {
  const { column, toY, radius, masks } = frame;
  return (
    <>
      {frame.slots.bars.map(({ key, from, to }) => {
        const value = currentValue(frame.current, key, sensor);
        if (value == null) {
          return null;
        }
        const mask = key === 'sum' || !masks ? null : masks[key][sensor];
        const left = x + from * column;
        const barWidth = Math.max(1, (to - from) * column);
        return (
          <g key={key}>
            <rect
              data-part={key}
              x={left}
              y={Math.min(toY(value), toY(0))}
              width={barWidth}
              height={Math.max(1, Math.abs(toY(value) - toY(0)))}
              rx={Math.min(radius, barWidth / 3)}
              fill={off ? DISABLED_SENSOR_FILL : COLORS[key]}
            />
            {mask != null && (
              <rect
                data-part={`mask-${key}`}
                x={left}
                y={Math.min(toY(mask), toY(0))}
                width={barWidth}
                height={Math.max(1, Math.abs(toY(mask) - toY(0)))}
                fill="none"
                stroke={COLORS[key]}
                strokeWidth={1.2}
                strokeDasharray="3 2"
              />
            )}
          </g>
        );
      })}
    </>
  );
};

/** A sensor's column: its spread, its bars and - when `labelled` - its
 * number under the axis (switched off: gray, struck through). */
export const SensorColumn = ({
  frame,
  sensor,
  x,
  off,
  labelled,
  tick,
  testId,
}: {
  frame: ColumnFrame;
  sensor: number;
  x: number;
  off: boolean;
  labelled: boolean;
  /** Its label under the axis. */
  tick: ReactNode;
  testId: string;
}) => (
  <g data-sensor={sensor + 1} data-disabled={off || undefined} {...repeatedTestId(`${testId}-column`, sensor + 1)}>
    <SpreadGlyph frame={frame} sensor={sensor} x={x} off={off} />
    <CurrentBars frame={frame} sensor={sensor} x={x} off={off} />
    {labelled && (
      <text
        x={x + frame.column / 2}
        y={SVG_H - 8}
        textAnchor="middle"
        fontSize={10}
        fill={off ? DISABLED_SENSOR_STROKE : COLORS.muted}
        textDecoration={off ? 'line-through' : undefined}
      >
        {tick}
      </text>
    )}
  </g>
);

/** What a click does on the hovered column, else how many are shown - and
 * that a followed one stays although it is below the level. */
export const ColumnsStatus = ({
  hovered,
  selected,
  shown,
  count,
  keptBelowLevel,
  testId,
}: {
  hovered: number | null;
  selected: readonly number[];
  shown: number;
  count: number;
  keptBelowLevel: boolean;
  testId: string;
}) => {
  const { t } = useTranslation();
  const text =
    hovered != null
      ? t(selected.includes(hovered) ? 'measurement_compare_sensor_click_remove' : 'measurement_compare_sensor_click_add', {
          sensor: hovered + 1,
        })
      : t('measurement_columns_shown', { shown, total: count });
  return (
    <div className="sensor-columns-status" data-testid={childTestId(testId, 'status')}>
      {text}
      {keptBelowLevel && ` · ${t('measurement_columns_kept_selected')}`}
    </div>
  );
};
