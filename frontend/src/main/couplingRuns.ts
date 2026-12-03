/**
 * The Ankopplung runs of a geologger location (GET
 * /v1/location/<pk>/coupling-runs/, backend viewsets/coupling_runs_mixin.py):
 * the logger's check that its electrodes couple to the ground - one run per
 * measuring cycle and section, kept apart from the Dichtungskontrolle
 * measurements. Values in µV by sensor_order - 1, like the measurements'.
 */

/** ProgeoLocation.PROJECT_TYPE_CHOICES.GEOLOGGER - the only product with Ankopplung runs. */
export const GEOLOGGER_PROJECT_TYPE = 2;

export type CouplingDevice = {
  id: number;
  name: string;
  /** Point names by sensor_order - 1. */
  points: string[];
};

export type CouplingRun = {
  id: number;
  device: number;
  measured: string;
  /** Ohne, µV. */
  eigenpotenzial: number[];
  /** Mit, µV. */
  wirkpotenzial: number[];
  /** Differenz, V (null: none). */
  differenz: (number | null)[];
  /** sensor_order of the electrodes without a value (0 in the lists). */
  missing: number[];
  stempel: { signalu?: number; signali?: number; messspannung?: number; referenzpunkt?: number };
};

export type CouplingAnswer = {
  devices: CouplingDevice[];
  runs: CouplingRun[];
  limit: number;
};

/** One electrode of a run - missing ones (no value) are left out. */
export type CouplingElectrode = {
  order: number;
  name: string;
  /** mV. */
  ohne: number;
  mit: number;
  differenz: number;
};

/** A run with what its table row shows (mV). */
export type CouplingRow = CouplingRun & {
  section: string;
  electrodes: number;
  total: number;
  meanOhne: number | null;
  meanMit: number | null;
  /** The largest |Mit - Ohne| of the run. */
  maxDiff: number | null;
};

const MILLI = 1000;

export const electrodesOf = (run: CouplingRun, device: CouplingDevice | undefined): CouplingElectrode[] => {
  const missing = new Set(run.missing);
  return run.eigenpotenzial.flatMap((ohne, index) => {
    const order = index + 1;
    const mit = run.wirkpotenzial[index];
    if (missing.has(order) || mit == null) {
      return [];
    }
    return [{
      order,
      name: device?.points[index] ?? String(order),
      ohne: ohne / MILLI,
      mit: mit / MILLI,
      differenz: (mit - ohne) / MILLI,
    }];
  });
};

const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

export const couplingRows = (answer: CouplingAnswer | null): CouplingRow[] => {
  if (!answer) {
    return [];
  }
  const devices = new Map(answer.devices.map((device) => [device.id, device]));
  return answer.runs.map((run) => {
    const device = devices.get(run.device);
    const electrodes = electrodesOf(run, device);
    return {
      ...run,
      section: device?.name ?? String(run.device),
      electrodes: electrodes.length,
      total: run.eigenpotenzial.length,
      meanOhne: mean(electrodes.map((electrode) => electrode.ohne)),
      meanMit: mean(electrodes.map((electrode) => electrode.mit)),
      maxDiff: electrodes.length ? Math.max(...electrodes.map((electrode) => Math.abs(electrode.differenz))) : null,
    };
  });
};

/** mV with two decimals, "–" for none. */
export const formatMillivolt = (value: number | null | undefined) => (value == null ? '–' : value.toFixed(2));

/** Ascending, nulls last (DataTable reverses it for descending). */
export const byNumber = <T,>(pick: (row: T) => number | null) => (a: T, b: T) => {
  const left = pick(a);
  const right = pick(b);
  if (left == null || right == null) {
    return left == null && right == null ? 0 : left == null ? 1 : -1;
  }
  return left - right;
};
