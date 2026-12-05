import { type RefObject, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { childTestId, repeatedTestId } from '../../testIds';
import { labelEveryOf, snapped, snapStepOf } from '../../main/thresholdMixer';
import { sensorThresholdOf } from './sensorThresholdArea';
import { useWheelHint, useZoomWheel, WheelZoomHint } from '../ui/wheelZoom';
import MeasurementCompareTooltip from './MeasurementCompareTooltip';
import { columnSlots, columnWidthOf, niceTicks, peakOf, type SensorSpread, shownSensors } from './sensorColumns';
import {
  COLORS,
  columnTooltip,
  dividersOf,
  PLOT_H,
  PLOT_TOP,
  SVG_H,
  tickDigitsOf,
  toggledPart,
  yDomain,
  type Current,
  type Part,
} from './sensorColumnsPlotMath';
import {
  ColumnBackground,
  ColumnsGutter,
  ColumnsStatus,
  ColumnsToolbar,
  FilterBand,
  GroupDividers,
  SensorColumn,
  type ColumnFrame,
  type YScale,
} from './SensorColumnsParts';
import useElementWidth from '../ui/useElementWidth';
import type { SensorNaming } from './sensorNaming';
import './SensorColumnsPlot.css';

const TOOLTIP_INSET = 8;

const DEFAULT_PARTS: ReadonlySet<Part> = new Set(['minmax', 'sigma', 'mean', 'ep', 'wp', 'masks']);

type SensorColumnsPlotProps = {
  /** Sensors (pair index 0..count-1). */
  count: number;
  /** WP − EP per sensor over the period. */
  spread: SensorSpread;
  /** The slider's measurement per sensor; null without one. */
  current: Current | null;
  /** Its time, shown in the tooltip. */
  currentLabel?: string | null;
  /** A Störungsprofil's masks per sensor: outlines over the EP / WP bars. */
  masks?: Current | null;
  /** The location's alarm threshold: ±it is the green area. */
  threshold: number | null;
  /** Sensors (pair index) with an own threshold. */
  sensorThresholds?: ReadonlyMap<number, number> | null;
  /** Switched off: gray (disabledSensors.ts). */
  disabledSensors?: ReadonlySet<number> | null;
  /** The sensors the second plot follows - tinted in their colour. */
  selected: readonly number[];
  colorOf: (sensor: number) => string;
  /** Sensors (pair index) pointed out from outside - e.g. a hovered measure
   * event's: framed orange (only among the shown columns). */
  highlighted?: readonly number[] | null;
  /** A click on a column: follow the sensor below, or stop. */
  onToggleSensor: (sensor: number) => void;
  /** The y range over all measurements of the period (locked while sliding);
   * the second one includes WP + EP. Null: from the shown values. */
  yRange: [number, number] | null;
  yRangeWithSum?: [number, number] | null;
  /** The sensors of several devices: their names and dividers (sensorNaming.ts). */
  naming?: SensorNaming | null;
  /** The values are multiples of each sensor's threshold (ratioScale.ts): the threshold is 1. */
  ratioScale?: boolean;
  testId?: string;
};

/** The y scale over [low, high]: heights in the plot, the grip's snap step and the ticks. */
const yScaleOf = ([low, high]: [number, number]): YScale => {
  const span = high - low || 1;
  const step = snapStepOf(span);
  const ticks = niceTicks(low, high);
  return {
    toY: (value) => PLOT_TOP + ((high - Math.min(Math.max(value, low), high)) / span) * PLOT_H,
    levelAt: (y) => Math.max(0, snapped(high - ((y - PLOT_TOP) / PLOT_H) * span, step)),
    high,
    step,
    ticks,
    tickDigits: tickDigitsOf(ticks),
  };
};

/** The columns' width - fitting the scroller's width, or zoomed (Ctrl +
 * wheel; the plain wheel scrolls and shows how to zoom). */
const useColumnZoom = (scrollerRef: RefObject<HTMLDivElement | null>, shownCount: number) => {
  const [zoom, setZoom] = useState<number | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  const width = useElementWidth(scrollerRef);
  const column = columnWidthOf(width, shownCount, zoom);
  useZoomWheel(
    scrollerRef,
    (event) => setZoom((currentZoom) => (currentZoom ?? column) * (event.deltaY < 0 ? 1.25 : 0.8)),
    showWheelHint,
  );
  return { zoomed: zoom != null, resetZoom: () => setZoom(null), column, plotWidth: Math.max(width, column * shownCount), wheelHint };
};

/**
 * The measurements' first plot, built like the threshold mixer: a column per
 * sensor - slim for 4 sensors, scrolling (Ctrl + wheel zooms) for 300 - with
 * the period's spread of WP − EP on the left (whisker min–max, box the middle 50 % (25th-75th percentile),
 * mean) and the slider's measurement on the right (bars EP | WP, WP + EP on
 * demand), side by side so nothing hides anything. The green area is ±the
 * alarm threshold. The grip on the axis hides every sensor whose |WP − EP|
 * stays below its level in the period (followed ones stay). A click
 * follows a sensor in the second plot.
 */
/** The optional props with their defaults. */
const optionsOf = (props: SensorColumnsPlotProps) => ({
  currentLabel: props.currentLabel ?? null,
  masks: props.masks ?? null,
  sensorThresholds: props.sensorThresholds ?? null,
  naming: props.naming ?? null,
  ratioScale: props.ratioScale ?? false,
  testId: props.testId ?? 'sensor-columns',
});

const SensorColumnsPlot = (props: SensorColumnsPlotProps) => {
  const { count, spread, current, selected } = props;
  const { currentLabel, masks, sensorThresholds, naming, ratioScale, testId } = optionsOf(props);
  const { t } = useTranslation();
  const [parts, setParts] = useState<ReadonlySet<Part>>(DEFAULT_PARTS);
  const [level, setLevel] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const shown = useMemo(() => shownSensors(count, spread, level, selected), [count, spread, level, selected]);
  const pointedOut = useMemo(() => new Set(props.highlighted ?? []), [props.highlighted]);
  const { column, plotWidth, zoomed, resetZoom, wheelHint } = useColumnZoom(scrollerRef, shown.length);

  // -- y scale ---------------------------------------------------------------
  const withSum = parts.has('sum');
  const { yRange, yRangeWithSum } = props;
  const domain = useMemo(
    () => yDomain({ withSum, yRange, yRangeWithSum: yRangeWithSum ?? null, spread, current }),
    [withSum, yRange, yRangeWithSum, spread, current],
  );
  const scale = yScaleOf(domain);
  const { toY } = scale;

  // -- what a column shows -----------------------------------------------------
  const bars = (['ep', 'wp', 'sum'] as const).filter((key) => parts.has(key) && current);
  const withSpread = parts.has('minmax') || parts.has('sigma') || parts.has('mean');
  const shownMasks = parts.has('masks') ? masks : null;
  const thresholdOf = (sensor: number) => sensorThresholdOf(sensor, props.threshold, sensorThresholds);
  const frame: ColumnFrame = {
    column,
    toY,
    radius: Math.min(3, column / 12),
    parts,
    slots: columnSlots(withSpread, bars),
    spread,
    current,
    masks: shownMasks,
  };

  const tooltip =
    hovered == null
      ? null
      : columnTooltip({
          sensor: hovered,
          bars,
          withSpread,
          spread,
          current,
          masks: shownMasks,
          threshold: thresholdOf(hovered),
          label: currentLabel,
          naming,
          t,
        });

  // -- pointer over the columns ---------------------------------------------------
  const sensorAt = (event: { currentTarget: Element; clientX: number }) => {
    const box = event.currentTarget.getBoundingClientRect();
    return shown[Math.floor((event.clientX - box.left) / column)] ?? null;
  };

  const every = labelEveryOf(column);

  return (
    <div className="sensor-columns" data-testid={testId}>
      {/* Legend and the filter, left-aligned with the text above. */}
      <ColumnsToolbar
        parts={parts}
        onToggle={(part) => setParts((currentParts) => toggledPart(currentParts, part))}
        withCurrent={current != null}
        withMasks={masks != null}
        level={level}
        hidden={count - shown.length}
        count={count}
        onShowAll={() => setLevel(0)}
        zoomed={zoomed}
        onZoomReset={resetZoom}
        testId={testId}
      />

      <div className="sensor-columns-chart">
        {/* The y-axis with the "hide below" grip stays put while the columns scroll. */}
        <ColumnsGutter
          scale={scale}
          level={level}
          onLevel={setLevel}
          ratioScale={ratioScale}
          testId={testId}
        />

        <div className="sensor-columns-scroll-wrap">
          <div
            ref={scrollerRef}
            className="sensor-columns-scroller"
            tabIndex={0}
            role="group"
            aria-label={t('plot_help_by_sensor_title')}
            data-testid={childTestId(testId, 'scroller')}
          >
            <svg
              width={plotWidth}
              height={SVG_H}
              className="sensor-columns-plot"
              onPointerMove={(event) => setHovered(sensorAt(event))}
              onPointerLeave={() => setHovered(null)}
              onClick={(event) => {
                const sensor = sensorAt(event);
                if (sensor != null) {
                  props.onToggleSensor(sensor);
                }
              }}
              data-testid={childTestId(testId, 'plot')}
            >
              {scale.ticks.map((tick) => (
                <line key={tick} x1={0} x2={plotWidth} y1={toY(tick)} y2={toY(tick)} stroke={COLORS.grid} />
              ))}
              {/* Per column: its threshold area and, followed, its colour - behind everything. */}
              {shown.map((sensor, index) => (
                <ColumnBackground
                  key={`bg-${sensor}`}
                  x={index * column}
                  column={column}
                  toY={toY}
                  threshold={thresholdOf(sensor)}
                  selectedColor={selected.includes(sensor) ? props.colorOf(sensor) : null}
                  hovered={hovered === sensor}
                  pointedOut={pointedOut.has(sensor)}
                  testId={repeatedTestId(`${testId}-selected`, sensor)}
                />
              ))}
              <FilterBand level={level} width={plotWidth} toY={toY} testId={testId} />
              <line x1={0} x2={plotWidth} y1={toY(0)} y2={toY(0)} stroke={COLORS.baseline} strokeWidth={1.5} />
              <GroupDividers dividers={dividersOf(naming, shown, column)} testId={testId} />

              {shown.map((sensor, index) => (
                <SensorColumn
                  key={sensor}
                  frame={frame}
                  sensor={sensor}
                  x={index * column}
                  off={props.disabledSensors?.has(sensor) ?? false}
                  labelled={index % every === 0}
                  tick={naming ? naming.tick(sensor) : sensor + 1}
                  testId={testId}
                />
              ))}
            </svg>
          </div>
          <WheelZoomHint visible={wheelHint} radius={0} testId={childTestId(testId, 'wheel-hint')} />
          {tooltip && (
            <MeasurementCompareTooltip
              tooltip={tooltip}
              activeKey={null}
              testId={childTestId(testId, 'tooltip')}
              style={{ top: TOOLTIP_INSET, right: TOOLTIP_INSET }}
            />
          )}
        </div>
      </div>
      <ColumnsStatus
        hovered={hovered}
        selected={selected}
        shown={shown.length}
        count={count}
        keptBelowLevel={hovered != null && peakOf(spread, hovered) < level}
        testId={testId}
      />
    </div>
  );
};

export default SensorColumnsPlot;
