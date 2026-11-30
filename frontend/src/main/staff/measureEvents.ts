/**
 * The staff page of the measure events (MeasureEventsView): types of
 * GET /v1/measure-events/, GET /v1/measure-events/<id>/ and
 * POST /v1/measure-events/<id>/review/ (v1/viewsets/measure_events_viewset.py)
 * and the pure helpers.
 */

import { INK, SEMANTIC } from '../../styles/chartTheme';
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
  ordering?: string | null;
};

/** The list URL; filters that are empty stay out (no `ordering`: the server's random order). */
export const measureEventsUrl = (filters: MeasureEventFilters = {}) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value));
    }
  }
  const text = query.toString();
  return text ? `${MEASURE_EVENTS_URL}?${text}` : MEASURE_EVENTS_URL;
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
