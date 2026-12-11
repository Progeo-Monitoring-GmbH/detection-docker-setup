import { INTERVAL_OPTIONS } from './deviceParams';

/** The answer's interval has 4 digits (seconds). */
const LEGACY_MAX_INTERVAL = 9999;
/** The 30 s / 1 min steps are for the WLAN controllers - a GPRS controller starts at 5 min. */
const LEGACY_MIN_INTERVAL = 300;

type LegacyValues = {
  interval: number | null;
  pull_resistance: number | null;
  sensor_count: number | null;
  pe: boolean | null;
  main_interval: number | null;
};

export type LegacyConfig = {
  script: string;
  role: 'main' | 'second';
  project_id: number;
  second_project_id: number | null;
  editable: Record<
    'interval' | 'pull_resistance' | 'sensor_count' | 'pe',
    boolean
  >;
  values: LegacyValues;
  reply: string;
  fields: {
    pd: string;
    interval: number | null;
    reset: string;
    sensors: number | null;
    earth: number | null;
  } | null;
  answered: boolean;
  missing: Record<string, string[]>;
  /** ATOM DTU bridge status of the latest measurement (null: none sent). */
  modem?: LegacyModem | null;
};

/** Battery voltage and radio of an ATOM DTU bridge (backend: legacy/atom_bridge.py). */
export type LegacyModem = {
  battery_v: number | null;
  /** 1 Telekom, 2 Vodafone, 3 o2, 4 1&1, 9 other network. */
  provider: number | null;
  provider_name: string | null;
  /** 0-31, 99 = no signal. */
  csq: number | null;
  rssi_dbm: number | null;
  measured_at: string | null;
};

export type LegacyForm = {
  interval: number;
  pull_resistance: number;
  sensor_count: string;
  pe: boolean;
};

export const toForm = (values: LegacyValues): LegacyForm => ({
  interval: values.interval ?? 1800,
  pull_resistance: values.pull_resistance ?? 136,
  sensor_count: values.sensor_count != null ? String(values.sensor_count) : '',
  pe: Boolean(values.pe),
});

/** The interval choices that fit into the answer, plus the current value. */
export const legacyIntervalOptions = (current: number) => {
  const options = INTERVAL_OPTIONS.filter(
    (option) =>
      option.value >= LEGACY_MIN_INTERVAL &&
      option.value <= LEGACY_MAX_INTERVAL,
  );
  return options.some((option) => option.value === current)
    ? options
    : [{ value: current, label: `${current} s` }, ...options];
};

/** The changed editable values - only those are sent. */
export const changedValues = (config: LegacyConfig, form: LegacyForm) => {
  const changes: Record<string, number | boolean> = {};
  const { editable, values } = config;
  if (editable.interval && form.interval !== values.interval) {
    changes.interval = form.interval;
  }
  if (
    editable.pull_resistance &&
    form.pull_resistance !== values.pull_resistance
  ) {
    changes.pull_resistance = form.pull_resistance;
  }
  const sensors = Number(form.sensor_count);
  if (
    editable.sensor_count &&
    form.sensor_count !== '' &&
    sensors !== values.sensor_count
  ) {
    changes.sensor_count = sensors;
  }
  if (editable.pe && form.pe !== Boolean(values.pe)) {
    changes.pe = form.pe;
  }
  return changes;
};
