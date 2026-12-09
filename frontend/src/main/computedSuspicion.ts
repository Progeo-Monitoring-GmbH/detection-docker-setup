/**
 * Computed suspicion points ("berechnete Verdachtsstellen", every product -
 * mx-PEEL needed them first) - the over-threshold sensors of the selected range
 * aggregated into the places a leak most likely is (backend:
 * /v1/alarm/computed-clusters/, helper/suspicion_clusters.py, concept in
 * docs/mx_peel_suspicion_points.md). Pure helpers - the hook is
 * useComputedSuspicion, the list ComputedSuspicionPanel, the markers on the
 * plan components/device/SuspicionMarkers.
 */
import type { AlarmSpan } from '../components/device/FrameSlider';
import type { SuspicionPlanMarker } from '../components/device/SuspicionMarkers';
import type { Severity } from '../components/ui/kit/SeverityBadge';
import type { AlarmState } from '../components/ui/kit/StateBadge';

/** One line of an "Alarm-Verlauf": a reading of an over-threshold sensor. */
export type AlarmHistoryEntry = {
  id: number | string;
  triggered_at: string | null;
  value: number | null;
  /** The threshold the reading was judged against (ProgeoAlarm.threshold). */
  threshold?: number | null;
  state: AlarmState;
  /** The sensor - set in a computed point's history (several sensors). */
  sensor_id?: number;
};

/**
 * smartex® mx-va / mx-al: a segment (measuring field) of a point's sensors
 * over the threshold - these products compute no leak position, the
 * segment is the leak (backend helper/suspicion_segments.py).
 */
export type SuspicionSegment = {
  id: string;
  /** The field's name ("mx 04"); null: unnamed - its sensors name it. */
  name: string | null;
  lageplan: number | null;
  /** Outline as fractions of the plan image (0..1, y down) - like every
   * heat limitation, not moved by the plan's point alignment. */
  points: Array<[number, number]>;
  /** The point's sensors in it. */
  sensor_ids: number[];
  /** Their highest reading's ratio to the threshold. */
  exceedance?: number | null;
};

/** One computed point, as /v1/alarm/computed-clusters/ answers it. */
export type ComputedSuspicionPoint = {
  id: string;
  /** Normalized position - the coordinates of the heatmap's sensor_points;
   * null: the sensor isn't placed on a Lageplan (a point of its own, no ring). */
  x: number | null;
  y: number | null;
  /** The Lageplan (view) it lies on. */
  lageplan: number | null;
  /** 0..1 of the plan's strongest point. */
  strength: number;
  sensor_ids: number[];
  state: AlarmState;
  active: boolean;
  severity: Severity | null;
  max_value: number | null;
  /** The peak's ratio to its threshold - what customers see. */
  max_exceedance: number | null;
  /** The device's pulldown code (staff: readings in Ω). */
  pulldown?: number | null;
  first_seen: string | null;
  last_seen: string | null;
  readings: number;
  alarm_ids: number[];
  pending_ack_alarm_ids: number[];
  /** Position in metres on a calibrated plan. */
  x_m: number | null;
  y_m: number | null;
  /** The member sensors' alarm history, newest first. */
  alarms: AlarmHistoryEntry[];
  /** smartex® mx-va / mx-al: the segments of its sensors, strongest first -
   * marked instead of a ring at x/y; empty or left out: the ring. */
  segments?: SuspicionSegment[];
};

/** What the Status tab shows: the computed points or the per-sensor
 * Verdachtsstellen (staff can switch). */
export type SuspicionMode = 'computed' | 'sensors';

/** Customers always see the computed points; staff pick. */
export const effectiveSuspicionMode = (
  isStaff: boolean,
  picked: SuspicionMode,
): SuspicionMode => (isStaff ? picked : 'computed');

/** "A", "B", ... "Z", "AA", ... - the letter of the n-th point (0-based),
 * the same on the plan and in the list. */
export const pointLetter = (index: number): string => {
  let rest = index;
  let letter = '';
  do {
    letter = String.fromCharCode(65 + (rest % 26)) + letter;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);
  return letter;
};

/** The member sensors, short: "12, 13, 15" - at most `limit`, then "+n". */
export const sensorList = (
  sensorIds: number[],
  label: (id: number) => string,
  limit = 4,
) => {
  const shown = sensorIds.slice(0, limit).map(label);
  const more = sensorIds.length - shown.length;
  return more > 0 ? `${shown.join(', ')} +${more}` : shown.join(', ');
};

/** The middle of a segment's outline (its area's centroid; the corners'
 * mean when it has no area) - where its letter goes. */
export const segmentCentre = (
  outline: Array<[number, number]>,
): [number, number] | null => {
  if (outline.length === 0) {
    return null;
  }
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  outline.forEach(([x, y], index) => {
    const [nx, ny] = outline[(index + 1) % outline.length];
    const cross = x * ny - nx * y;
    twiceArea += cross;
    cx += (x + nx) * cross;
    cy += (y + ny) * cross;
  });
  if (Math.abs(twiceArea) < 1e-12) {
    const mean = (axis: 0 | 1) =>
      outline.reduce((sum, corner) => sum + corner[axis], 0) / outline.length;
    return [mean(0), mean(1)];
  }
  return [cx / (3 * twiceArea), cy / (3 * twiceArea)];
};

/** The segments of a point with an outline - none: it keeps its ring. */
const drawnSegments = (point: ComputedSuspicionPoint) =>
  (point.segments ?? []).filter((segment) => segment.points?.length >= 3);

/** The names of a point's segments: "mx 04, mx 05" - an unnamed one by
 * its sensors; null without segments (the caller names its sensors). */
export const segmentNamesOf = (
  point: Pick<ComputedSuspicionPoint, 'segments'>,
  label: (id: number) => string,
): string | null => {
  const names = (point.segments ?? []).map(
    (segment) => segment.name || sensorList(segment.sensor_ids, label),
  );
  // At most four names, then "+n" - as the sensor lists.
  return names.length ? sensorList(names.map((_, index) => index), (index) => names[index]) : null;
};

/** The markers of the points on the plan: lettered as in the list - a
 * point of an unplaced sensor keeps its letter but has no ring. A point
 * with segments (mx-va / mx-al) marks them instead of its position, its
 * letter in the middle of the strongest one. */
export const suspicionMarkersOf = (
  points: ComputedSuspicionPoint[],
): SuspicionPlanMarker[] =>
  points.flatMap((point, index) => {
    if (point.x == null || point.y == null) {
      return [];
    }
    const segments = drawnSegments(point);
    const badge = segments.length ? segmentCentre(segments[0].points) : null;
    return [
      {
        id: point.id,
        x: point.x,
        y: point.y,
        lageplan: point.lageplan,
        label: pointLetter(index),
        state: point.state,
        strength: point.strength,
        seenFrom: momentOf(point.first_seen),
        seenUntil: momentOf(point.last_seen),
        ...(segments.length && badge
          ? { segments: segments.map((segment) => segment.points), badge }
          : {}),
      },
    ];
  });

/** The markers on the shown view (Lageplan) - those of no plan on every view. */
export const suspicionsOnPlan = (
  markers: SuspicionPlanMarker[] | undefined,
  planId: number | null,
): SuspicionPlanMarker[] | undefined =>
  markers?.filter(
    (marker) => marker.lageplan == null || marker.lageplan === planId,
  );

/** An ISO-8601 moment as ms - null without one or when unreadable. */
const momentOf = (iso: string | null | undefined) => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * The markers detected in the shown frame: a frame holds the time from its
 * start to the next frame's (`timestamps` in seconds, as the heatmap's; the
 * newest one up to now) - a marker shows while that overlaps its detection
 * (seenFrom..seenUntil). Without a detection time a marker always shows;
 * without frames (or none picked) all do.
 */
export const suspicionsAtFrame = (
  markers: SuspicionPlanMarker[] | undefined,
  timestamps: number[] | undefined,
  frameIndex: number | null,
): SuspicionPlanMarker[] | undefined => {
  const start = frameIndex != null ? timestamps?.[frameIndex] : undefined;
  if (!markers || timestamps == null || start == null) {
    return markers;
  }
  const next = timestamps[(frameIndex ?? 0) + 1];
  const from = start * 1000;
  const until = next != null ? next * 1000 : Number.POSITIVE_INFINITY;
  return markers.filter((marker) => {
    if (marker.seenFrom == null) {
      return true;
    }
    return (
      marker.seenFrom < until && (marker.seenUntil ?? marker.seenFrom) >= from
    );
  });
};

/**
 * The points' periods on the plan's frame slider - one lane each
 * (FrameSlider): from their first to their last reading over the threshold,
 * an active one up to `now`. Named by `title` with their letter (as in the
 * list), `details` the tooltip's lines. Points without a first detection
 * are left out.
 */
export const suspicionSpansOf = (
  points: ComputedSuspicionPoint[],
  now: number,
  title: (letter: string) => string,
  details: (point: ComputedSuspicionPoint) => AlarmSpan['details'],
): AlarmSpan[] =>
  points.flatMap((point, index) => {
    const from = momentOf(point.first_seen);
    if (from == null) {
      return [];
    }
    const until = Math.max(momentOf(point.last_seen) ?? from, from);
    return [
      {
        key: point.id,
        from,
        to: point.active ? Math.max(now, until) : until,
        label: title(pointLetter(index)),
        state: point.state,
        active: point.active,
        details: details(point),
      },
    ];
  });

/** The URL of the points for a location and range. */
export const computedSuspicionUrl = (
  locationId: number,
  days: number,
  demo: boolean,
) =>
  demo
    ? `/v1/demo/alarm-computed-clusters/?location=${locationId}&days=${days}`
    : `/v1/alarm/computed-clusters/?location=${locationId}&days=${days}`;
