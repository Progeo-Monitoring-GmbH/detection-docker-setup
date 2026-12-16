/**
 * The measure timeline of a location's devices (MeasureTimeline): when each
 * measurement ran and where two devices measured at the same time - their
 * measurements overlap and disturb each other then.
 *
 * A measurement ends when we receive it (its last_fetched) and lasts
 * sensors / 16 * 3 s: a MUX board has 16 sensors and takes about 3 s.
 */

export const SENSORS_PER_MUX = 16;
export const SECONDS_PER_MUX = 3;

/** How long a measurement of `sensors` sensors lasts (ms). */
export const measureDurationMs = (sensors: number) => (sensors / SENSORS_PER_MUX) * SECONDS_PER_MUX * 1000;

/** /v1/status/location_measure_timeline/: per device [receive time (epoch ms), sensor count]. */
export type TimelineAnswer = {
  from: number;
  to: number;
  devices: TimelineDevice[];
  series: Record<string, [number, number][]>;
};

export type TimelineDevice = { id: number; label: string };

export type TimelineMeasurement = {
  device: number;
  start: number;
  end: number;
  sensors: number;
};

/** What is loaded: [from, to) and the measurements in it per device, oldest first. */
export type TimelineData = {
  from: number;
  to: number;
  devices: TimelineDevice[];
  measurements: Record<number, TimelineMeasurement[]>;
};

/** A span in which devices measured at the same time. */
export type Overlap = {
  start: number;
  end: number;
  /** The devices measuring in it, by id (ascending). */
  devices: number[];
};

export type Overlaps = {
  /** Merged spans, oldest first. */
  spans: Overlap[];
  /** The measurements that overlap one of another device. */
  measurements: Set<TimelineMeasurement>;
};

export const DAY_MS = 86_400_000;

/** The ranges to choose from (days) - the first is loaded right away, the others on demand. */
export const TIMELINE_RANGES = [7, 30, 90, 365] as const;
export type TimelineRange = (typeof TIMELINE_RANGES)[number];

/** The most one request spans (the backend allows 31 days) - a year comes in steps, the timeline grows with each. */
export const CHUNK_DAYS = 30;

const measurementsOf = (answer: TimelineAnswer): Record<number, TimelineMeasurement[]> =>
  Object.fromEntries(
    answer.devices.map((device) => [
      device.id,
      (answer.series[String(device.id)] ?? []).map(([end, sensors]) => ({
        device: device.id,
        start: end - measureDurationMs(sensors),
        end,
        sensors,
      })),
    ]),
  );

/**
 * The loaded data with an answer added: its range joins the loaded one (the
 * timeline loads backwards, chunk by chunk), its measurements are merged in
 * time order - the device list is the newest answer's.
 */
export const mergeAnswer = (data: TimelineData | null, answer: TimelineAnswer): TimelineData => {
  const added = measurementsOf(answer);
  if (!data) {
    return { from: answer.from, to: answer.to, devices: answer.devices, measurements: added };
  }
  const measurements: Record<number, TimelineMeasurement[]> = {};
  for (const device of answer.devices) {
    measurements[device.id] = [...(added[device.id] ?? []), ...(data.measurements[device.id] ?? [])].sort(
      (a, b) => a.end - b.end,
    );
  }
  return {
    from: Math.min(data.from, answer.from),
    to: Math.max(data.to, answer.to),
    devices: answer.devices,
    measurements,
  };
};

/**
 * Where measurements of different devices overlap: a sweep over all of them
 * by start - each one against those still running when it starts. Touching
 * ones (one ends as the next starts) don't overlap. Overlapping spans that
 * meet are merged into one.
 */
export const findOverlaps = (measurements: Record<number, TimelineMeasurement[]>): Overlaps => {
  const all = Object.values(measurements)
    .flat()
    .filter((measurement) => measurement.end > measurement.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const raw: Overlap[] = [];
  const overlapping = new Set<TimelineMeasurement>();
  let running: TimelineMeasurement[] = [];
  for (const measurement of all) {
    running = running.filter((other) => other.end > measurement.start);
    for (const other of running) {
      if (other.device !== measurement.device) {
        raw.push({
          start: measurement.start,
          end: Math.min(other.end, measurement.end),
          devices: [other.device, measurement.device],
        });
        overlapping.add(other);
        overlapping.add(measurement);
      }
    }
    running.push(measurement);
  }
  // raw is ordered by start: merge the ones that meet.
  const spans: Overlap[] = [];
  for (const overlap of raw) {
    const last = spans[spans.length - 1];
    if (last && overlap.start <= last.end) {
      last.end = Math.max(last.end, overlap.end);
      last.devices = [...new Set([...last.devices, ...overlap.devices])].sort((a, b) => a - b);
    } else {
      spans.push({ ...overlap, devices: [...overlap.devices].sort((a, b) => a - b) });
    }
  }
  return { spans, measurements: overlapping };
};

/**
 * The requests that load [rangeStart, loadedFrom): steps of CHUNK_DAYS
 * backwards from what is loaded, newest first - none if it is loaded.
 */
export const missingChunks = (loadedFrom: number, rangeStart: number): [number, number][] => {
  const chunks: [number, number][] = [];
  for (let to = loadedFrom; to > rangeStart; to -= CHUNK_DAYS * DAY_MS) {
    chunks.push([Math.max(rangeStart, to - CHUNK_DAYS * DAY_MS), to]);
  }
  return chunks;
};

/**
 * Epoch ms as Plotly date-axis value in the browser's time: Plotly shows a
 * number as UTC, so the zone's offset is added (numbers draw faster than
 * date strings - a year holds tens of thousands of measurements).
 */
export const plotTime = (ms: number) => ms - new Date(ms).getTimezoneOffset() * 60_000;
