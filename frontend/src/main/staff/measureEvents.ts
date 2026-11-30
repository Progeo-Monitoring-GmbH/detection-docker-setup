/**
 * The staff page of the measure events (MeasureEventsView): types of
 * GET /v1/measure-events/, GET /v1/measure-events/<id>/ and
 * POST /v1/measure-events/<id>/review/ (v1/viewsets/measure_events_viewset.py)
 * and the pure helpers.
 */

export const MEASURE_EVENTS_URL = '/v1/measure-events/';

/** The classes of a rating - in the order of the keys 1-6. */
export type EventClass = 'leak' | 'step' | 'box' | 'spike' | 'overlay' | 'none';
export const EVENT_CLASSES: EventClass[] = ['leak', 'step', 'box', 'spike', 'overlay', 'none'];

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
    features: Record<string, number>;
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
    sensors: MeasureEventSensorSeries[];
    mean: (number | null)[];
  };
};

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

export const measureEventUrl = (id: number) => `${MEASURE_EVENTS_URL}${id}/`;
export const reviewUrl = (id: number) => `${measureEventUrl(id)}review/`;

/** The orderings the server allows, by column id. */
export const ORDERING_FIELDS = {
  onset: 'onset_at',
  predicted: 'predicted_score',
  reviews: 'review_count',
} as const;

/** The strongest class of the mean ratings (ties: the order of EVENT_CLASSES), null without ratings. */
export const strongestClass = (ratings: Ratings): { cls: EventClass; level: number } | null => {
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
