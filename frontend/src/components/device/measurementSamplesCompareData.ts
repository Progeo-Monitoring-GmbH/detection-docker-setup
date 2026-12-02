/* The data of MeasurementSamplesCompareChart: its measurements as time
   series, the slider's frames and the plots' places - pure, no React. */
import { parseTimestamp } from '../../main/alarmUtils';
import { formatDate } from '../../main/dateFormat';
import { potentialsOf, type signedBands } from './measurementBands';

export type MeasurementCompareRow = {
  id: number;
  device: number;
  last_fetched: string | null;
  samples: number[];
  pair_abs_values?: number[];
};

type DiffPoint = {
  pairIndex: number;
  value: number;
};

type DiffSeries = {
  id: number;
  lastFetched: string | null;
  points: DiffPoint[];
  /** EP / WP by sensor - empty without samples. */
  ep: number[];
  wp: number[];
};

/** One measurement of the time slider, oldest first. */
export type Frame = {
  id: number;
  /** Epoch ms. */
  ms: number;
  ep: number[];
  wp: number[];
};

/** Per sensor: mean, deviation and range of WP - EP (measurementBands). */
export type CompareBands = ReturnType<typeof signedBands>;

/** `selected` with `sensor` added (sorted) or, if it was in there, removed. */
export const toggledSensor = (selected: number[], sensor: number) =>
  selected.includes(sensor)
    ? selected.filter((entry) => entry !== sensor)
    : [...selected, sensor].sort((a, b) => a - b);

/** `selected` with `added` (sorted, each once). */
export const withSensors = (selected: number[], added: number[]) =>
  [...new Set([...selected, ...added])].sort((a, b) => a - b);

/** The change of each value since the one before (none for the first). */
export const stepChanges = (values: number[]) =>
  values.map((value, index) => (index > 0 ? value - values[index - 1] : null));

/** Sensors are counted from 1 (as on the heatmap); their index from 0. */
export const sensorNumber = (sensor: number) => sensor + 1;

/** The mean of `values` - 0 without any. */
export const meanOf = (values: number[]) =>
  values.length
    ? values.reduce((acc, value) => acc + value, 0) / values.length
    : 0;

/** EP / WP of the interleaved samples (measurementBands). */
const toPotentials = potentialsOf;

const toPairAbsDiff = (
  samples: number[] | null | undefined,
  pairAbsValues?: number[] | null,
): DiffPoint[] => {
  if (Array.isArray(pairAbsValues) && pairAbsValues.length) {
    return pairAbsValues.map((value, index) => ({
      pairIndex: index,
      value: Number(value || 0),
    }));
  }

  if (!Array.isArray(samples) || !samples.length) {
    return [];
  }

  const points: DiffPoint[] = [];
  const pairCount = Math.floor(samples.length / 2);
  for (let i = 0; i < pairCount; i += 1) {
    const left = Number(samples[i * 2] || 0);
    const right = Number(samples[i * 2 + 1] || 0);
    points.push({ pairIndex: i, value: Math.abs(left - right) });
  }
  return points;
};

export const toDiffSeries = (row: MeasurementCompareRow): DiffSeries => {
  const { ep, wp } = toPotentials(row.samples);
  const points = toPairAbsDiff(row.samples, row.pair_abs_values);
  return {
    id: row.id,
    lastFetched: row.last_fetched,
    points,
    ep,
    wp,
  };
};

/** The measurements over time (oldest first) - the time plots' data. */
export const toTimeSeries = (series: DiffSeries[]) => {
  // The time plots are date axes: x values are the measurement timestamps
  // (epoch ms), so the axis shows real dates instead of row indices.
  const orderedSeries = [...series].reverse();

  const x: number[] = [];
  const y: number[] = [];
  // The sum's mean per sensor - the sensor average.
  const mean: number[] = [];
  const measurementDateTime: string[] = [];
  // Per measurement: its id (a click moves the slider to it), its
  // |EP - WP| by sensor (the selected sensors' plot) and its EP / WP by
  // sensor (the tooltip of a hovered sensor line).
  const ids: number[] = [];
  const pairs: number[][] = [];
  const potentials: { ep: number[]; wp: number[] }[] = [];
  orderedSeries.forEach((entry) => {
    const ts = parseTimestamp(entry.lastFetched);
    if (ts == null) {
      return; // cannot be placed on the date axis
    }
    const sum = entry.points.reduce((acc, point) => acc + point.value, 0);
    x.push(ts);
    y.push(sum);
    mean.push(entry.points.length ? sum / entry.points.length : 0);
    measurementDateTime.push(formatDate(entry.lastFetched, 'dateTimeSeconds'));
    ids.push(entry.id);
    pairs.push(entry.points.map((point) => point.value));
    potentials.push({ ep: entry.ep, wp: entry.wp });
  });
  return { x, y, mean, measurementDateTime, ids, pairs, potentials };
};

export type TimeSeries = ReturnType<typeof toTimeSeries>;

/** The slider's frames: the measurements with a time, oldest first. */
export const framesOf = (rows: MeasurementCompareRow[]): Frame[] =>
  rows
    .flatMap((row) => {
      const ms = parseTimestamp(row.last_fetched);
      return ms == null
        ? []
        : [{ id: row.id, ms, ...toPotentials(row.samples) }];
    })
    .sort((a, b) => a.ms - b.ms);

/** How many sensors the "most / least active" buttons add. */
export const ACTIVE_SENSOR_COUNT = 2;

/** The most / least active sensors: by their mean |EP - WP| over the
 * measurements (the second plot's values). Sensors without any signal (0
 * throughout) are left out - they would always be the least active. */
export const activeSensorsOf = (series: TimeSeries) => {
  const sums: number[] = [];
  series.pairs.forEach((values) =>
    values.forEach((value, sensor) => {
      sums[sensor] = (sums[sensor] ?? 0) + Math.abs(value);
    }),
  );
  const ranked = sums
    .flatMap((sum, sensor) => (sum > 0 ? [{ sensor, sum }] : []))
    .sort((a, b) => b.sum - a.sum)
    .map(({ sensor }) => sensor);
  return {
    most: ranked.slice(0, ACTIVE_SENSOR_COUNT),
    least: ranked.slice(-ACTIVE_SENSOR_COUNT).reverse(),
  };
};

/** Every sensor that reported at least one measurement - the pool for
 * "Add random sensor". */
export const availableSensorsOf = (series: TimeSeries) => {
  const count = series.pairs.reduce(
    (highest, values) => Math.max(highest, values.length),
    0,
  );
  return Array.from({ length: count }, (_, sensor) => sensor).filter((sensor) =>
    series.pairs.some((values) => values[sensor] != null),
  );
};

/** [from, to] with 5 % room - from 0 unless it is negative; null if empty. */
const padded = (from: number, to: number): [number, number] | null => {
  if (to <= from) {
    return null;
  }
  const padding = (to - from) * 0.05;
  return [from < 0 ? from - padding : 0, to + padding];
};

/** The first plot's y-axis is locked to all measurements of the slider -
 * low (negative) as well as high - so it doesn't rescale with every step;
 * a second range includes WP + EP (shown on demand). */
export const upperRangesOf = (
  frames: Frame[],
  bands: CompareBands,
  maskLines: { ep: number[]; wp: number[] } | null,
) => {
  if (!frames.length) {
    return { base: null, withSum: null };
  }
  let low = 0;
  let high = 0;
  let sumLow = 0;
  let sumHigh = 0;
  const include = (value: number) => {
    low = Math.min(low, value);
    high = Math.max(high, value);
  };
  [bands.upper, bands.lower, bands.max, bands.min].forEach((values) =>
    values.forEach(include),
  );
  maskLines?.ep.forEach(include);
  maskLines?.wp.forEach(include);
  frames.forEach(({ ep, wp }) => {
    ep.forEach((value, i) => {
      include(value);
      include(wp[i]);
      sumLow = Math.min(sumLow, value + wp[i]);
      sumHigh = Math.max(sumHigh, value + wp[i]);
    });
  });
  return {
    base: padded(low, high),
    withSum: padded(Math.min(low, sumLow), Math.max(high, sumHigh)),
  };
};

/** Heights (px) of the time plots and of what lies between them, top to
 * bottom: the second plot's controls (measured), the second plot, its axis
 * and the third plot's legend, the third plot (its axis title is in the
 * bottom margin). The first plot is SensorColumnsPlot, above the figure. */
const SENSORS_PX = 150;
const SENSORS_AXIS_PX = 64;
const SUM_PX = 120;
/** The controls' height before they are measured (one row). */
export const TOOLBAR_PX = 34;

export type PlotGeometry = {
  /** The whole figure's height (px). */
  height: number;
  /** Paper heights (0..1) of the two time plots. */
  sensors: [number, number];
  sum: [number, number];
  /** Where the second plot's controls start (px from the figure's top). */
  toolbarTop: number;
};

/** The plots' places for the controls' height and the figure's margins. */
export const plotGeometry = (
  toolbarPx: number,
  top: number,
  bottom: number,
): PlotGeometry => {
  const inner = toolbarPx + SENSORS_PX + SENSORS_AXIS_PX + SUM_PX;
  const at = (px: number) => px / inner;
  return {
    height: inner + top + bottom,
    sensors: [
      at(SUM_PX + SENSORS_AXIS_PX),
      at(SUM_PX + SENSORS_AXIS_PX + SENSORS_PX),
    ],
    sum: [0, at(SUM_PX)],
    toolbarTop: top,
  };
};
