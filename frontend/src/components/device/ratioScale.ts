/**
 * The measurement plots in "× threshold": every sensor's EP and WP divided
 * by its own threshold (sensorThresholdOf), so |WP − EP| = 1 is exactly its
 * alarm threshold. All the plots compute linearly from EP / WP (differences,
 * absolute values, sums, means, spreads), so scaling the input once puts
 * every plot, column and tooltip on the same ratio scale.
 */
import { sensorThresholdOf } from './sensorThresholdArea';

/** Factor per sensor (pair index) - null when there is no threshold to scale by. */
export type SensorFactor = (sensor: number) => number;

export const ratioFactorOf = (
  threshold: number | null | undefined,
  sensorThresholds: ReadonlyMap<number, number> | null | undefined,
): SensorFactor | null => {
  // Without the location's threshold some sensors would have none: then the
  // plots stay in mV rather than mixing units.
  if (threshold == null || !(threshold > 0)) {
    return null;
  }
  return (sensor) => 1 / (sensorThresholdOf(sensor, threshold, sensorThresholds) ?? threshold);
};

type SampleRow = { samples: number[]; pair_abs_values?: number[] };

/** A measurement with its interleaved samples [EP, WP, ...] (and |WP − EP|) scaled per sensor. */
export const scaledRow = <R extends SampleRow>(row: R, factorOf: SensorFactor): R => ({
  ...row,
  samples: Array.isArray(row.samples)
    ? row.samples.map((value, index) => Number(value || 0) * factorOf(Math.floor(index / 2)))
    : row.samples,
  ...(Array.isArray(row.pair_abs_values)
    ? { pair_abs_values: row.pair_abs_values.map((value, index) => Number(value || 0) * factorOf(index)) }
    : {}),
});

/** Per-sensor values (e.g. noise masks) scaled like the measurements. */
export const scaledBySensor = (values: readonly number[], factorOf: SensorFactor) =>
  values.map((value, sensor) => value * factorOf(sensor));
