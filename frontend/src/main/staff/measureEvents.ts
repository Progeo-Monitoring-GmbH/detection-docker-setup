/**
 * The staff page of the measure events (MeasureEventsView): types of
 * GET /v1/measure-events/ (+ summary/), GET /v1/measure-events/<id>/,
 * POST /v1/measure-events/<id>/review/ and the superusers' deletes
 * (v1/viewsets/measure_events_viewset.py) and the pure helpers.
 */

import { CATEGORICAL, INK, OTHER, SEMANTIC } from '../../styles/chartTheme';
import { median } from './chartTheme';

export const MEASURE_EVENTS_URL = '/v1/measure-events/';

/** The classes of a rating - in the order of the keys 1-6. */
export type EventClass = 'leak' | 'step' | 'box' | 'spike' | 'overlay' | 'none';
export const EVENT_CLASSES: EventClass[] = [
  'leak',
  'step',
  'box',
  'spike',
  'overlay',
  'none',
];

/** The levels of a rating (percent) - the keys 0-4. */
export const RATING_LEVELS = [0, 25, 50, 75, 100] as const;
export type RatingLevel = (typeof RATING_LEVELS)[number];
export type Ratings = Partial<Record<EventClass, RatingLevel>>;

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
  review_count: number;
  /** The mean rating per class - empty until the user rated the event. */
  mean_ratings: Ratings;
  reviewed_by_me: boolean;
};

export type MeasureEventReview = {
  user: string | null;
  ratings: Ratings;
  comment: string;
  updated_at: string | null;
};

export type MeasureEventSensorSeries = {
  sensor_order: number;
  /** One of the event's sensors - false: added by the reviewer (?sensors=). */
  in_event: boolean;
  d: (number | null)[];
  ep: (number | null)[];
  wp: (number | null)[];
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
  };
  my_review: MeasureEventReview | null;
  /** The others' reviews - empty until the user rated the event. */
  reviews: MeasureEventReview[];
  series: {
    times: string[];
    /** The event's sensors, then the added ones. */
    sensors: MeasureEventSensorSeries[];
    /** |WP-EP| over all sensors of the device. */
    mean: (number | null)[];
    /** All sensors of the device (sorted) - what the reviewer may add. */
    available_sensors: number[];
    /**
     * The outdoor climate at the location per cell (°C, % rH, °C) - Open-Meteo,
     * hourly, the half hours between filled; null where missing (no
     * coordinates, not fetched yet by a search run).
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

export type MeasureEventFilters = {
  project?: string | number | null;
  predicted?: string | null;
  mine?: 'unreviewed' | 'all' | null;
  complete?: '1' | '0' | null;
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

/** The fixed colour of each class in the pie chart: the categorical palette in class order, "none" grey. */
export const CLASS_COLORS: Record<EventClass, string> = {
  leak: CATEGORICAL[0],
  step: CATEGORICAL[1],
  box: CATEGORICAL[2],
  spike: CATEGORICAL[3],
  overlay: CATEGORICAL[4],
  none: OTHER,
};

export const measureEventUrl = (id: number, sensors: number[] = []) =>
  `${MEASURE_EVENTS_URL}${id}/${sensors.length ? `?sensors=${sensors.join(',')}` : ''}`;

/** Sensors a reviewer may add to the chart - the server's limit. */
export const MAX_EXTRA_SENSORS = 30;
export const reviewUrl = (id: number) => `${MEASURE_EVENTS_URL}${id}/review/`;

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

/** A score 0..1 as "82 %". */
export const formatScore = (score: number) => `${Math.round(score * 100)} %`;

/** Plotly wants the naive "YYYY-MM-DD HH:MM:SS" of the server's local times; the offset (if any) is dropped. */
export const plotTime = (iso: string) => iso.slice(0, 19).replace('T', ' ');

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

/** The event sensor with the largest range of |WP-EP| in the window (any sensor without event sensors). */
export const strongestSensor = (sensors: MeasureEventSensorSeries[]) => {
  const candidates = sensors.some((sensor) => sensor.in_event)
    ? sensors.filter((sensor) => sensor.in_event)
    : sensors;
  let best: MeasureEventSensorSeries | null = null;
  let bestRange = -Infinity;
  for (const sensor of candidates) {
    const spread = range(sensor.d);
    if (spread > bestRange) {
      best = sensor;
      bestRange = spread;
    }
  }
  return best;
};

/**
 * The event's span (shaded, onset to end - to the window's end while it
 * runs) and its markers: onset dashed ink, peak solid blue, end dotted grey -
 * over the whole height of the plot (`yref`: "paper", or "y2 domain" for one
 * subplot).
 */
export const markerShapes = (
  times: string[],
  onsetAt: string,
  peakAt: string,
  endAt: string | null,
  xref = 'x',
  yref = 'paper',
) => {
  const line = (at: string, color: string, dash: string) => ({
    type: 'line',
    xref,
    yref,
    x0: plotTime(at),
    x1: plotTime(at),
    y0: 0,
    y1: 1,
    line: { color, width: 1.5, dash },
  });
  const last = times.length ? times[times.length - 1] : onsetAt;
  return [
    {
      type: 'rect',
      xref,
      yref,
      x0: plotTime(onsetAt),
      x1: plotTime(endAt ?? last),
      y0: 0,
      y1: 1,
      fillcolor: SEMANTIC.selectionFill,
      line: { width: 0 },
      layer: 'below',
    },
    line(onsetAt, INK, 'dash'),
    line(peakAt, SEMANTIC.frame, 'solid'),
    ...(endAt ? [line(endAt, SEMANTIC.summary, 'dot')] : []),
  ];
};
