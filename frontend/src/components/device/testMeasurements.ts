/** Types and pure rules of the "Test-Messungen" (ProvisionTestMeasurements). */

/** helper/device_commands.check_test_pairs (sensors numbered from 1). */
export type TestCheck = {
  status: 'ok' | 'warn' | 'fail';
  rising: number;
  start: number | null;
  end: number | null;
  /** The single MUX the test segment belongs to (1-based), if detected. */
  mux: number | null;
  /** Signal outside the detected test segment: sensors and summed values. */
  noise: number;
  noise_sensors: number;
  /** 0-100: share of the total signal that lies inside the test segment. */
  quality: number;
  outliers: number[];
  reasons: string[];
};

/** A MUX the controller reports as answering with fewer channels than it has. */
type MuxFault = { mux: number; missing_channels: number };

/** A row of GET /v1/device/provision/test-measurements/. */
export type TestMeasurement = {
  id: number;
  time: string | null;
  event?: string | null;
  count: number;
  max: number | null;
  pairs: number[];
  check: TestCheck;
  /** raw_data.mux_faults of the controller's sample - [] (or missing) without any. */
  mux_faults?: MuxFault[];
  /** The pairs as a bar chart (data URL, 150 px high, at most 600 wide). */
  png: string;
};

export type TestState = {
  measurements: TestMeasurement[];
  expected_rising: number;
  /** Sensors the controller reports (latest measurement or provisioning). */
  sensor_count?: number;
  /** MUXes of the controller (16 sensors each) - the choices of "Emulate Measurement". */
  mux_count: number;
  pending_commands: string[];
  last_command_poll: string | null;
};

/** A MUX carries 16 sensor pairs. */
const MUX_SENSORS = 16;

/** The backend's TEST_MEASUREMENTS_LIMIT - the list never grows beyond it. */
const TEST_MEASUREMENTS_LIMIT = 50;

/** Incremental polls return only new rows - merge them newest first. */
export const mergeTestState = (current: TestState | null, data: TestState): TestState => {
  if (!current) {
    return data;
  }
  const byId = new Map<number, TestMeasurement>();
  [...(data.measurements ?? []), ...current.measurements].forEach((row) => {
    if (!byId.has(row.id)) {
      byId.set(row.id, row);
    }
  });
  return {
    ...current,
    ...data,
    measurements: [...byId.values()].slice(0, TEST_MEASUREMENTS_LIMIT),
  };
};

/** The MUXes of the controller. Existing controllers can have more sensors
 * than their provisioning token; the measurements are the authoritative
 * count (444 sensors = 28 MUXes). */
export const muxCountOf = (state: TestState | null, measurements: TestMeasurement[]) => {
  const measuredSensors = measurements.reduce(
    (maximum, row) => Math.max(maximum, row.count),
    0,
  );
  return Math.max(
    state?.mux_count ?? 1,
    Math.ceil((state?.sensor_count ?? measuredSensors) / MUX_SENSORS),
    Math.ceil(measuredSensors / MUX_SENSORS),
  );
};

/** The badge colour of a quality (0-100 %). */
export const qualityBg = (quality: number) => {
  if (quality >= 95) {
    return 'success';
  }
  if (quality >= 80) {
    return 'info';
  }
  return quality >= 60 ? 'warning' : 'danger';
};

/** Per MUX the check of its newest test measurement, and the MUX faults the
 * newest measurement reports (the controller's current state). */
export const muxStates = (measurements: TestMeasurement[]) => {
  // Do not rely on the array order: the datatable sorts by time and the
  // incremental poll merges responses, so the newest measurement for a MUX is
  // not necessarily the first row in `measurements`. Pick by id (pk) instead.
  const newest = new Map<number, TestCheck>();
  const byNewest = [...measurements].sort((left, right) => right.id - left.id);
  const faults = new Map<number, number>(
    (byNewest[0]?.mux_faults ?? []).map((fault) => [fault.mux, fault.missing_channels]),
  );
  byNewest.forEach((row) => {
    const mux = Number(row.check.mux);
    if (Number.isInteger(mux) && mux > 0 && !newest.has(mux)) {
      newest.set(mux, row.check);
    }
  });
  return { newest, faults };
};
