/**
 * The staff page of the measure events (MeasureEventsView): types of
 * GET /v1/measure-events/ (+ summary/), GET /v1/measure-events/<id>/,
 * POST /v1/measure-events/<id>/review/ and the superusers' deletes
 * (v1/viewsets/measure_events_viewset.py) and the pure helpers.
 */

import {
  CATEGORICAL,
  DATA_FAULT,
  INK,
  OTHER,
  SEMANTIC,
} from '../../styles/chartTheme';
import { median } from './chartTheme';

export const MEASURE_EVENTS_URL = '/v1/measure-events/';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The classes of a rating - in the order of the keys 1-7 ("corrupt": Daten beschädigt). */
export type EventClass =
  | 'leak'
  | 'step'
  | 'box'
  | 'spike'
  | 'overlay'
  | 'none'
  | 'corrupt';
export const EVENT_CLASSES: EventClass[] = [
  'leak',
  'step',
  'box',
  'spike',
  'overlay',
  'none',
  'corrupt',
];

/** The levels of a rating (percent) - the keys 0-4. */
export const RATING_LEVELS = [0, 25, 50, 75, 100] as const;
export type RatingLevel = (typeof RATING_LEVELS)[number];
export type Ratings = Partial<Record<EventClass, RatingLevel>>;

/** Where an event comes from: a search run, or a region a reviewer marked. */
export type EventOrigin = 'detected' | 'manual';

/** A row of the list (the index of the events, one per event). */
export type MeasureEventRow = {
  id: number;
  project_id: number;
  event_id: number;
  location_id: number | null;
  location_name: string | null;
  device_id: number;
  device_label: string;
  onset_at: string | null;
  sensor_count: number;
  predicted: EventClass | null;
  predicted_score: number | null;
  magnitude: number | null;
  complete: boolean;
  origin: EventOrigin;
  review_count: number;
  /** The mean rating per class - empty until the user rated the event. */
  mean_ratings: Ratings;
  reviewed_by_me: boolean;
};

export type MeasureEventReview = {
  user: string | null;
  /** The sensor rated - null: the whole event (a review from before the rating per sensor). */
  sensor_order: number | null;
  ratings: Ratings;
  comment: string;
  updated_at: string | null;
};

/** Why a sensor is in the event: it founded it (its own edge or spike) or was recruited (rising with them). */
type SensorRole = 'founder' | 'recruit';

export type MeasureEventSensorSeries = {
  sensor_order: number;
  /** Its measure point's name (null: unnamed) - "149-7": position 7 on measuring line 149. */
  name?: string | null;
  /** The measuring line (MPLE) of such a name: the sensors on one line are wired together. */
  line?: number | null;
  /** null: not known (an older search run, a region marked by hand). */
  role?: SensorRole | null;
  /** Its rise at the onset, its noise and the threshold of its role - as the detector sees them. */
  rise?: number | null;
  noise?: number | null;
  threshold?: number | null;
  d: (number | null)[];
  ep: (number | null)[];
  wp: (number | null)[];
};

/** A measure point on the plan: x/y (y downwards), a dm band to x_end/y_end. */
export type MeasureEventPlanPoint = {
  sensor_order: number;
  x: number;
  y: number;
  x_end: number | null;
  y_end: number | null;
};

/** The device's measure points on its plan (the one holding most of them). */
export type MeasureEventPlan = {
  /** x/y are image pixels, true to scale - false: normalized, the plan's aspect unknown. */
  scaled: boolean;
  /** The plan's calibration (a scale bar) - null: not calibrated. */
  meters_per_pixel: number | null;
  points: MeasureEventPlanPoint[];
};

/** GET /v1/measure-events/<id>/ */
export type MeasureEventDetail = {
  index: MeasureEventRow;
  event: {
    id: number;
    device_id: number;
    onset_at: string | null;
    peak_at: string | null;
    end_at: string | null;
    complete: boolean;
    sensor_orders: number[];
    pair_indices: number[];
    features: MeasureEventFeatures;
    scores: Record<string, number>;
    predicted: EventClass | null;
    magnitude: number | null;
    detector_version: string;
    review_count: number;
    origin: EventOrigin;
    /** Who marked a manual event (null: detected, or the user is gone). */
    created_by: string | null;
  };
  /** My ratings, one per sensor (sensor_order null: a whole-event review from before). */
  my_reviews: MeasureEventReview[];
  /** All reviews - empty until the user rated a sensor of the event. */
  reviews: MeasureEventReview[];
  series: {
    /**
     * Every reading of the window (full resolution, uneven steps); a row
     * without values where the device was silent far longer than usual - the
     * lines break there. All arrays below hold one value per time.
     */
    times: string[];
    /** The event's sensors. */
    sensors: MeasureEventSensorSeries[];
    /** |WP-EP| over all sensors of the device. */
    mean: (number | null)[];
    /** All sensors of the device (sorted) - what a region marked on the chart may take. */
    available_sensors: number[];
    /**
     * The outdoor climate at the location per reading (°C, % rH, °C) - Open-Meteo,
     * hourly, interpolated between; null where missing (no coordinates, not
     * fetched yet by a search run).
     */
    temperature: (number | null)[];
    humidity: (number | null)[];
    dew_point: (number | null)[];
    /**
     * The dew point of the device's own climate sensor (°C) - null where
     * missing or implausible; all null for the leak controllers (no sensor).
     */
    device_dew_point?: (number | null)[];
    /** "open-meteo" when the window holds outdoor values, else null. */
    climate_source?: string | null;
    /** The device's measure points on its plan (the minimap) - null without any. */
    plan?: MeasureEventPlan | null;
  };
};

/** Whether a series holds any value (climate: all null without climate data). */
export const hasValues = (values: (number | null)[] | undefined) =>
  (values ?? []).some((value) => value != null);

/** The event's features (helper/measure_events/features.py) - NaN arrives as null. */
export type MeasureEventFeatures = Record<
  string,
  number | boolean | null | undefined
>;

type MeasureEventFilters = {
  project?: string | number | null;
  predicted?: string | null;
  mine?: 'unreviewed' | 'all' | null;
  complete?: '1' | '0' | null;
  origin?: EventOrigin | null;
  search?: string | null;
};

type MeasureEventListQuery =MeasureEventFilters & {
  ordering?: string | null;
  /** The random order's seed (no `ordering`); "Random" draws a new one. */
  seed?: string | number | null;
  page?: number | null;
  page_size?: number | null;
};

/** `base` with the query; empty values stay out. */
const withQuery = (base: string, query: Record<string, unknown>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }
  const text = params.toString();
  return text ? `${base}?${text}` : base;
};

/** The list URL; filters that are empty stay out (no `ordering`: the server's random order). */
export const measureEventsUrl = (query: MeasureEventListQuery = {}) =>
  withQuery(MEASURE_EVENTS_URL, query);

/** One page of the list (GET /v1/measure-events/). */
export type MeasureEventPage = {
  count: number;
  pages: number;
  elements: MeasureEventRow[];
};

/** Rows per page of the list - the server allows up to 200. */
export const PAGE_SIZES = [25, 50, 100, 200];
export const DEFAULT_PAGE_SIZE = 50;

/** A new seed of the random order (a non-negative integer, as the server wants). */
export const newSeed = () => String(Math.floor(Math.random() * 1_000_000_000));

/** GET /v1/measure-events/summary/ - the events of the filters by predicted class. */
export type MeasureEventSummary = {
  total: number;
  /** Of them rated at least once. */
  reviewed: number;
  by_class: Partial<Record<EventClass, number>>;
};

export const summaryUrl = (filters: MeasureEventFilters = {}) =>
  withQuery(`${MEASURE_EVENTS_URL}summary/`, filters);

/** Events one "delete all of the filters" may take at most - the server's cap. */
export const MAX_DELETE_MATCHING = 5000;

/** Superusers: POST {ids} / POST {confirm_count} with the filters as query. */
export const BULK_DELETE_URL = `${MEASURE_EVENTS_URL}bulk-delete/`;
export const deleteMatchingUrl = (filters: MeasureEventFilters = {}) =>
  withQuery(`${MEASURE_EVENTS_URL}delete-matching/`, filters);

/** The answer of the deletes. */
export type DeleteResult = { deleted: number; deleted_reviewed: number };

/**
 * The fixed colour of each class in the pie chart: the categorical palette in
 * class order, "none" grey, corrupt data its own (DATA_FAULT).
 */
export const CLASS_COLORS: Record<EventClass, string> = {
  leak: CATEGORICAL[0],
  step: CATEGORICAL[1],
  box: CATEGORICAL[2],
  spike: CATEGORICAL[3],
  overlay: CATEGORICAL[4],
  none: OTHER,
  corrupt: DATA_FAULT,
};

/** The kinds of corrupt data the detector flags (features corrupt_<kind>, detector rules-6). */
export const CORRUPT_KINDS = [
  'frozen',
  'stuck_ceiling',
  'glitch',
  'range',
  'identical',
  'length',
] as const;

export const measureEventUrl = (id: number) => `${MEASURE_EVENTS_URL}${id}/`;

/** POST {ratings, comment, sensor_orders} - one review per sensor. */
export const reviewUrl = (id: number) => `${MEASURE_EVENTS_URL}${id}/review/`;
/** Sensors one rating may cover - the server's limit. */
export const MAX_REVIEW_SENSORS = 50;

/** The orderings the server allows, by column id. */
export const ORDERING_FIELDS = {
  onset: 'onset_at',
  predicted: 'predicted_score',
  reviews: 'review_count',
} as const;

/** The strongest class of the mean ratings (ties: the order of EVENT_CLASSES), null without ratings. */
export const strongestClass = (
  ratings: Ratings,
): { cls: EventClass; level: number } | null => {
  let best: { cls: EventClass; level: number } | null = null;
  for (const cls of EVENT_CLASSES) {
    const level = ratings[cls];
    if (level != null && (best === null || level > best.level)) {
      best = { cls, level };
    }
  }
  return best;
};

/**
 * The translation key naming a rating level in words - 0 "excluded", 100
 * "definite" - or null for the levels shown as a percentage (25-75).
 */
export const levelWordKey = (level: number) =>
  level === 0
    ? 'me_level_excluded'
    : level === 100
      ? 'me_level_definite'
      : null;

/**
 * The digit of a key press - the row of digits or the numeric keypad. The keypad
 * goes by its physical key (event.code), so it rates with Num Lock off too,
 * where its keys report arrows, Home, End, ... (keypad 4 would step the sensor).
 */
export const pressedDigit = (event: Pick<KeyboardEvent, 'key' | 'code'>) => {
  const keypad = /^Numpad([0-9])$/.exec(event.code ?? '');
  if (keypad) {
    return keypad[1];
  }
  return /^[0-9]$/.test(event.key) ? event.key : null;
};

/** A class's rated sensors (GET training/): "Definitiv" = every reviewer 100, "Ausgeschlossen" = every one 0. */
type TrainingClass = {
  sensors: number;
  definite: number;
  excluded: number;
};

/** How far the training data of the leak model has come (GET /v1/measure-events/training/). */
export type TrainingStats = {
  rated_sensors: number;
  reviewers: number;
  classes: Partial<Record<EventClass, TrainingClass>>;
  /** Pairs of reviewers on one class of one sensor; agree: at most one level apart. */
  agreement: { pairs: number; agree: number; leak_pairs: number; leak_agree: number };
  /** The evaluation set: its events, those with one reviewer, those with two. */
  evaluation: { events: number; started: number; complete: number };
  goals: { leak_sensors: number; leak_definite: number; evaluation_complete: number };
};

export const TRAINING_URL = '/v1/measure-events/training/';

/** A score 0..1 as "82 %". */
export const formatScore = (score: number) => `${Math.round(score * 100)} %`;

/** Plotly wants the naive "YYYY-MM-DD HH:MM:SS" of the server's local times; the offset (if any) is dropped. */
export const plotTime = (iso: string) => iso.slice(0, 19).replace('T', ' ');

/** Epoch ms of a Plotly time ("YYYY-MM-DD HH:MM:SS(.fff)", naive local) or a number; NaN if unreadable. */
export const plotMs = (value: string | number) =>
  typeof value === 'number'
    ? value
    : new Date(value.trim().replace(' ', 'T')).getTime();

const pad = (value: number) => String(value).padStart(2, '0');

/** Epoch ms as the naive local ISO time the server takes ("YYYY-MM-DDTHH:MM:00", to the minute). */
export const naiveIso = (ms: number) => {
  const at = new Date(ms);
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    `T${pad(at.getHours())}:${pad(at.getMinutes())}:00`
  );
};

/** Epoch ms as a Plotly time (naive local). */
const msPlotTime = (ms: number) => naiveIso(ms).replace('T', ' ');

// ------------------------------------------------------------------ manual events

/** POST {project_id, device_id, from, to, sensor_orders} - a region marked by hand. */
export const MANUAL_EVENT_URL = `${MEASURE_EVENTS_URL}manual/`;
/** The server's limits of a marked region. */
const MANUAL_MIN_MS = HOUR_MS;
const MANUAL_MAX_MS = 14 * DAY_MS;
export const MANUAL_MAX_SENSORS = 50;

/** A time span: epoch ms. */
export type MarkRange = { from: number; to: number };

/** The spans (hours) a moment of the frame slider can become an event over. */
export const POINT_SPAN_HOURS = [2, 6, 12, 24] as const;
export const DEFAULT_POINT_SPAN_HOURS = 6;

/**
 * The region of a manual event at one moment (the frame slider's, epoch
 * ms): `hours` around it - not beyond `now` (then reaching further back).
 */
export const pointRange = (time: number, hours: number, now: number = Date.now()): MarkRange => {
  const span = hours * HOUR_MS;
  const to = Math.min(time + span / 2, Math.max(now, time));
  return { from: to - span, to };
};

/** Why a region cannot be marked (a translation key), null when it can. */
export const manualRegionProblem = (range: MarkRange, sensorCount: number) => {
  const span = range.to - range.from;
  if (!(span >= MANUAL_MIN_MS)) {
    return 'me_mark_too_short';
  }
  if (span > MANUAL_MAX_MS) {
    return 'me_mark_too_long';
  }
  if (sensorCount < 1) {
    return 'me_mark_no_sensors';
  }
  if (sensorCount > MANUAL_MAX_SENSORS) {
    return 'me_mark_too_many';
  }
  return null;
};

/** The request body of POST manual/. */
export const manualEventBody = (
  projectId: number,
  deviceId: number,
  range: MarkRange,
  /** The sensor numbers, or the 0-based pairs (numbered by the server as at `from`). */
  sensors: { sensor_orders: number[] } | { pair_indices: number[] },
) => ({
  project_id: projectId,
  device_id: deviceId,
  from: naiveIso(range.from),
  to: naiveIso(range.to),
  ...sensors,
});

/** The staff page with one event opened (and its project filter). */
export const measureEventLink = (id: number, projectId: number) =>
  `/staff/measure-events/?event=${id}&project=${projectId}`;

// ------------------------------------------------------------------ the chart's view

/** The chart opens zoomed to the event ("event") or shows the whole 10-day window ("full"). */
export type ChartView = 'event' | 'full';

/** At most this visible span the lines get points too (single-cell spikes). */
const POINTS_MAX_MS = 2 * DAY_MS;

/** Whether a visible span (ms) is short enough for points on the lines. */
export const showsPoints = (spanMs: number) => spanMs <= POINTS_MAX_MS;

/**
 * The event's zoom (epoch ms): onset - max(2 x duration, 6 h) to the end
 * (the peak without end) + max(4 x duration, 12 h), clamped to the window
 * `times`.
 */
const eventZoom = (
  times: string[],
  onsetAt: string,
  peakAt: string,
  endAt: string | null,
): MarkRange => {
  const onset = plotMs(plotTime(onsetAt));
  const last = plotMs(plotTime(endAt ?? peakAt));
  const duration = Math.max(0, last - onset);
  let from = onset - Math.max(2 * duration, 6 * HOUR_MS);
  let to = last + Math.max(4 * duration, 12 * HOUR_MS);
  if (times.length) {
    from = Math.max(from, plotMs(plotTime(times[0])));
    to = Math.min(to, plotMs(plotTime(times[times.length - 1])));
  }
  return to > from
    ? { from, to }
    : { from: onset - 6 * HOUR_MS, to: last + 12 * HOUR_MS };
};

/** The whole window, first to last cell (epoch ms) - null without cells. */
export const fullWindow = (times: string[]): MarkRange | null =>
  times.length
    ? {
        from: plotMs(plotTime(times[0])),
        to: plotMs(plotTime(times[times.length - 1])),
      }
    : null;

/** The visible span (epoch ms) of a view. */
export const viewSpan = (
  view: ChartView,
  times: string[],
  onsetAt: string,
  peakAt: string,
  endAt: string | null,
): MarkRange | null =>
  view === 'event'
    ? eventZoom(times, onsetAt, peakAt, endAt)
    : fullWindow(times);

/** A span as a Plotly x range. */
export const plotRange = (range: MarkRange) => [
  msPlotTime(range.from),
  msPlotTime(range.to),
];

/** A ratio feature for display: clamped to 0..1 (real data has values outside, e.g. -7.35). */
export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** A number feature, null for missing / not a number. */
export const numberFeature = (features: MeasureEventFeatures, key: string) => {
  const value = features[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

/** Index of the onset's cell: the last time at or before the onset. */
export const onsetCell = (times: string[], onsetAt: string) => {
  const onset = plotTime(onsetAt);
  let cell = 0;
  times.forEach((time, index) => {
    if (plotTime(time) <= onset) {
      cell = index;
    }
  });
  return cell;
};

/**
 * |WP-EP| of a sensor minus its own baseline - the median of the cells
 * before the onset (the window's 3 days before it), rounded to 0.1.
 */
export const baselineDelta = (d: (number | null)[], onset: number) => {
  const base = median(
    d.slice(0, onset).filter((value): value is number => value != null),
  );
  return d.map((value) =>
    value == null ? null : Math.round((value - base) * 10) / 10,
  );
};

const range = (values: (number | null)[]) => {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    if (value != null) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  return high >= low ? high - low : -1;
};

/** The event sensor with the largest range of |WP-EP| in the window. */
export const strongestSensor = (sensors: MeasureEventSensorSeries[]) => {
  let best: MeasureEventSensorSeries | null = null;
  let bestRange = -Infinity;
  for (const sensor of sensors) {
    const spread = range(sensor.d);
    if (spread > bestRange) {
      best = sensor;
      bestRange = spread;
    }
  }
  return best;
};

/** The span's share of the visible range below which it is drawn as an outline of that width. */
const MIN_SPAN_SHARE = 0.01;
/** The span's fill - light, the data below stays readable. */
const SPAN_FILL = SEMANTIC.eventSpanFill;
const NO_FILL = SEMANTIC.noFill;

/**
 * The event's span (onset to end - to the window's end while it runs) and
 * its lines, thin so they hide no data: onset dashed ink, end dotted grey,
 * 1 px over the whole height (`yref` "paper", or "y2 domain" for one
 * subplot); the peak is a small triangle on the top edge
 * (markerAnnotations). A span narrower than MIN_SPAN_SHARE of `visibleMs`
 * (the visible range) is widened to that around its middle and drawn as an
 * outline only - a short event stays visible without covering its spike.
 */
export const markerShapes = (
  times: string[],
  onsetAt: string,
  endAt: string | null,
  xref = 'x',
  yref = 'paper',
  visibleMs: number | null = null,
) => {
  const line = (at: string, color: string, dash: string) => ({
    type: 'line',
    xref,
    yref,
    x0: plotTime(at),
    x1: plotTime(at),
    y0: 0,
    y1: 1,
    line: { color, width: 1, dash },
  });
  const last = times.length ? times[times.length - 1] : onsetAt;
  const start = plotMs(plotTime(onsetAt));
  const stop = plotMs(plotTime(endAt ?? last));
  const minimum = visibleMs != null ? visibleMs * MIN_SPAN_SHARE : 0;
  const middle = (start + stop) / 2;
  const span =
    stop - start < minimum
      ? {
          x0: msPlotTime(middle - minimum / 2),
          x1: msPlotTime(middle + minimum / 2),
          fillcolor: NO_FILL,
          line: { width: 1, color: SEMANTIC.selection },
        }
      : {
          x0: plotTime(onsetAt),
          x1: plotTime(endAt ?? last),
          fillcolor: SPAN_FILL,
          line: { width: 0 },
        };
  return [
    { type: 'rect', xref, yref, y0: 0, y1: 1, layer: 'below', ...span },
    line(onsetAt, INK, 'dash'),
    ...(endAt ? [line(endAt, SEMANTIC.summary, 'dot')] : []),
  ];
};

/** The peak: a small blue triangle just above the plot's top edge, outside the data (`yref` as markerShapes'). */
export const markerAnnotations = (
  peakAt: string,
  xref = 'x',
  yref = 'paper',
) => [
  {
    xref,
    yref,
    x: plotTime(peakAt),
    y: 1,
    yanchor: 'bottom',
    showarrow: false,
    text: '▼',
    font: { size: 9, color: SEMANTIC.frame },
  },
];

/** A region being marked: a dashed brand-blue outline over the whole height. */
export const draftShape = (range: MarkRange, xref = 'x', yref = 'paper') => ({
  type: 'rect',
  xref,
  yref,
  x0: msPlotTime(range.from),
  x1: msPlotTime(range.to),
  y0: 0,
  y1: 1,
  fillcolor: NO_FILL,
  line: { width: 1.5, color: SEMANTIC.selection, dash: 'dash' },
  layer: 'above',
});

/** A measured span's length: "40 s", "45 min", "3 h 05 min", "2 d 03 h 10 min". */
export const formatSpan = (ms: number) => {
  if (ms < 60_000) {
    return `${Math.round(ms / 1000)} s`;
  }
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = `${String(minutes % 60).padStart(2, '0')} min`;
  return days
    ? `${days} d ${String(hours).padStart(2, '0')} h ${rest}`
    : `${hours} h ${rest}`;
};

/**
 * A span measured by a drag: lightly filled over the whole height, its
 * length (`text`) on top - drawn after the drag ends (Plotly's own box shows
 * while dragging).
 */
export const measuredShapes = (range: MarkRange, text: string) => ({
  shapes: [
    {
      type: 'rect',
      xref: 'x',
      yref: 'paper',
      x0: msPlotTime(range.from),
      x1: msPlotTime(range.to),
      y0: 0,
      y1: 1,
      fillcolor: SEMANTIC.selectionFill,
      line: { width: 1, color: SEMANTIC.selection },
      layer: 'above',
    },
  ],
  annotations: [
    {
      xref: 'x',
      yref: 'paper',
      x: msPlotTime((range.from + range.to) / 2),
      y: 1,
      yanchor: 'top',
      showarrow: false,
      text: `<b>${text}</b>`,
      bgcolor: 'rgba(255, 255, 255, 0.9)',
      bordercolor: SEMANTIC.selection,
      borderpad: 3,
      font: { size: 12, color: SEMANTIC.selection },
    },
  ],
});

// ------------------------------------------------------------------ sensors: order, cap, rating

/** Sensors the heat strip and the mini charts show before "+ N more". */
export const SENSOR_DISPLAY_CAP = 25;

const ROLE_RANK: Record<string, number> = { founder: 0, recruit: 1 };

/**
 * The event's sensors as shown: the founders first, then the recruits (the
 * rest after them), each by their rise (highest first, unknown last); ties
 * keep the event's order.
 */
export const orderedSensors = (sensors: MeasureEventSensorSeries[]) =>
  sensors
    .map((sensor, index) => ({ sensor, index }))
    .sort(
      (a, b) =>
        (ROLE_RANK[a.sensor.role ?? ''] ?? 2) -
          (ROLE_RANK[b.sensor.role ?? ''] ?? 2) ||
        (b.sensor.rise ?? -Infinity) - (a.sensor.rise ?? -Infinity) ||
        a.index - b.index,
    )
    .map(({ sensor }) => sensor);

/** The short mark of a role in a row label: founder ●, recruit ○, none without one. */
export const roleMark = (role: SensorRole | null | undefined) =>
  role === 'founder' ? ' ●' : role === 'recruit' ? ' ○' : '';

/** A sensor's title: "S3", with its measure point's name "S3 · 149-7". */
export const sensorTitle = (short: string, name: string | null | undefined) =>
  name && name.trim() && name.trim() !== short ? `${short} · ${name.trim()}` : short;

/** Text for Plotly's HTML-like labels: < > & as entities. */
export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The measuring lines (MPLE) the sensors lie on, each once, sorted. */
export const sensorLines = (sensors: { line?: number | null }[]) =>
  [...new Set(sensors.map((sensor) => sensor.line).filter((line): line is number => line != null))].sort(
    (a, b) => a - b,
  );

/** My review covering a sensor: its own one, else a whole-event review from before (sensor null). */
export const reviewOfSensor = (
  reviews: MeasureEventReview[],
  order: number | null,
) =>
  reviews.find((review) => review.sensor_order === order) ??
  reviews.find((review) => review.sensor_order === null) ??
  null;

/** The sensors (of `sensors`) I rated - all of them with a whole-event review from before. */
export const ratedSensors = (
  reviews: MeasureEventReview[],
  sensors: number[],
) =>
  reviews.some((review) => review.sensor_order === null)
    ? [...sensors]
    : sensors.filter((order) =>
        reviews.some((review) => review.sensor_order === order),
      );

/** My reviews after a rating of `sensors`: theirs replaced, the others kept. */
export const withMyRating = (
  reviews: MeasureEventReview[],
  sensors: number[],
  ratings: Ratings,
  comment: string,
): MeasureEventReview[] => [
  ...reviews.filter(
    (review) =>
      review.sensor_order === null || !sensors.includes(review.sensor_order),
  ),
  ...sensors.map((order) => ({
    user: null,
    sensor_order: order,
    ratings,
    comment,
    updated_at: null,
  })),
];

/** The sensor `delta` steps from `from` in `order` (wrapping); the first one without `from`. */
export const stepSensor = (
  order: number[],
  from: number | null,
  delta: number,
) => {
  if (!order.length) {
    return null;
  }
  const at = from == null ? -1 : order.indexOf(from);
  if (at < 0) {
    return order[0];
  }
  return order[(((at + delta) % order.length) + order.length) % order.length];
};

/** The next sensor of `order` after `from` (wrapping) not in `rated` - null when all are. */
export const nextUnrated = (
  order: number[],
  rated: number[],
  from: number | null,
) => {
  const at = from == null ? -1 : order.indexOf(from);
  for (let step = 1; step <= order.length; step += 1) {
    const candidate = order[(at + step + order.length) % order.length];
    if (!rated.includes(candidate)) {
      return candidate;
    }
  }
  return null;
};

/**
 * A Ctrl/⌘-click: the sensor added to or taken from the selection - the last
 * one stays, and none is added beyond MAX_REVIEW_SENSORS (the server's limit).
 */
export const toggleSensor = (selection: number[], order: number) => {
  if (selection.includes(order)) {
    return selection.length > 1
      ? selection.filter((selected) => selected !== order)
      : selection;
  }
  return selection.length >= MAX_REVIEW_SENSORS
    ? selection
    : [...selection, order];
};
