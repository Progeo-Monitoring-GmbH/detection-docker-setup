/**
 * Staff on the Analyse page: the measure events of the location in the
 * frame slider's period (GET /v1/measure-events/timeline/) as the slider's
 * event lanes - coloured by their class, Ctrl/⌘ + click shows one in a
 * modal (its index id: `openId`).
 */

import type { TFunction } from 'i18next';
import type { EventLanes } from '../components/device/FrameSlider';
import {
  CLASS_COLORS,
  EVENT_CLASSES,
  type EventClass,
  type EventOrigin,
  formatScore,
  MEASURE_EVENTS_URL,
  naiveIso,
  plotMs,
  plotTime,
} from './staff/measureEvents';

/** One event of GET timeline/. */
export type TimelineEvent = {
  /** Its index id (opens it on the staff page) - null: not indexed yet. */
  id: number | null;
  event_id: number;
  device_id: number;
  onset_at: string;
  peak_at: string;
  end_at: string | null;
  complete: boolean;
  predicted: EventClass | null;
  predicted_score: number | null;
  sensor_orders: number[];
  origin: EventOrigin;
  review_count: number;
};

/** GET /v1/measure-events/timeline/ */
export type MeasureEventTimeline = {
  project_id: number;
  /** More events than the server sends (MAX_TIMELINE_EVENTS) - the first ones by onset. */
  truncated: boolean;
  events: TimelineEvent[];
};

const MINUTE_MS = 60_000;
/** Sensors a tooltip names before "…". */
const SHOWN_SENSORS = 12;

/** The URL of the events of `locationId` from `fromMs` to `toMs` (whole minutes, the end included). */
export const timelineUrl = (locationId: number, fromMs: number, toMs: number) =>
  `${MEASURE_EVENTS_URL}timeline/?${new URLSearchParams({
    location: String(locationId),
    from: naiveIso(fromMs),
    to: naiveIso(toMs + MINUTE_MS),
  }).toString()}`;

/** A time of the server (naive local ISO) as epoch ms. */
const msOf = (iso: string) => plotMs(plotTime(iso));

/** The sensor numbers, the first SHOWN_SENSORS of them. */
const sensorList = (orders: number[]) =>
  orders.length > SHOWN_SENSORS
    ? `${orders.slice(0, SHOWN_SENSORS).join(', ')} …`
    : orders.join(', ');

/**
 * The slider's event lanes: one span per event, from its onset to its end
 * (without one its peak), named "<class> · <score>"; the tooltip tells the
 * device (with several), the sensors and the ratings. null without events.
 */
export const eventLanesOf = (
  t: TFunction,
  timeline: MeasureEventTimeline | null,
  deviceNames: ReadonlyMap<number, string>,
): EventLanes | null => {
  // An answer without `events` (an error body, an older server) must not
  // take the whole Analyse page down: no lanes then.
  if (!timeline?.events?.length) {
    return null;
  }
  const spans = timeline.events.flatMap((event) => {
    const from = msOf(event.onset_at);
    const to = msOf(event.end_at ?? event.peak_at);
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return [];
    }
    const kind = event.predicted ?? 'none';
    const name = [
      t(`me_class_${kind}`),
      event.predicted_score != null ? formatScore(event.predicted_score) : null,
      event.origin !== 'detected' ? t(`me_${event.origin}`) : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const device = deviceNames.get(event.device_id);
    return [
      {
        key: `event-${event.event_id}`,
        from,
        to: Math.max(from, to),
        label: name,
        kind,
        details: [
          ...(device && deviceNames.size > 1
            ? [{ label: t('me_col_device'), value: device }]
            : []),
          {
            label: t('me_col_sensors'),
            value: sensorList(event.sensor_orders),
          },
          { label: t('me_col_reviews'), value: String(event.review_count) },
        ],
        // Ctrl/⌘ + click shows it in a modal (AnalysePanel) - only once indexed.
        openId: event.id,
        // Hovered: pointed out on the plan (the location's sensor numbers).
        sensors: event.sensor_orders,
      },
    ];
  });
  return {
    title: timeline.truncated
      ? t('analyse_events_title_truncated', { count: timeline.events.length })
      : t('analyse_events_title'),
    kinds: EVENT_CLASSES.map((cls) => ({
      key: cls,
      label: t(`me_class_${cls}`),
      color: CLASS_COLORS[cls],
    })),
    spans,
  };
};
