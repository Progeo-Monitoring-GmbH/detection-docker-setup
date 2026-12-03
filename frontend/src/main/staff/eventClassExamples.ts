/**
 * Picture-book examples of the measure-event classes (EventClassHelp): for
 * each class an idealised measurement series - the sensor of the event and,
 * where the class is told apart by them, a neighbour and a sensor further
 * away - as the rating guide (docs/specs/measure_events_rating_guide.md) describes
 * it. Values 0..1 (bottom..top of the plot), time 0..1 (left..right).
 */
import type { EventClass } from './measureEvents';

/** The sensor of the event, a neighbour (strong, but less) or one further away. */
export type ExampleRole = 'sensor' | 'neighbor' | 'far';

type ExampleSeries = { role: ExampleRole; values: number[] };

type ClassExample = {
  series: ExampleSeries[];
  /** Day boundaries (0..1) drawn faintly - where the time of day matters (box). */
  days?: number[];
};

/** Points per series. */
const POINTS = 96;

/** A small, repeatable wobble (the same picture on every render). */
const noise = (seed: number, amplitude: number) => {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return ((state / 2147483647) * 2 - 1) * amplitude;
  };
};

/** `shape(t)` sampled over 0..1 with a little noise. */
const sample = (shape: (t: number) => number, seed: number, amplitude = 0.012) => {
  const wobble = noise(seed, amplitude);
  return Array.from({ length: POINTS }, (_, i) => shape(i / (POINTS - 1)) + wobble());
};

/** Rapid rise at `start`, then a slow, exponential-looking decay. */
const leakShape = (base: number, height: number) => (t: number) => {
  const start = 0.22;
  if (t < start) {
    return base;
  }
  const rise = Math.min(1, (t - start) / 0.03);
  return base + height * rise * Math.exp(-Math.max(0, t - start - 0.03) / 0.3);
};

const inside = (t: number, spans: Array<[number, number]>) => spans.some(([from, to]) => t >= from && t < to);

export const CLASS_EXAMPLES: Record<EventClass, ClassExample> = {
  leak: {
    series: [
      { role: 'far', values: sample(() => 0.14, 3) },
      { role: 'neighbor', values: sample(leakShape(0.18, 0.3), 5) },
      { role: 'sensor', values: sample(leakShape(0.18, 0.68), 7) },
    ],
  },
  step: {
    series: [{ role: 'sensor', values: sample((t) => (t < 0.42 ? 0.24 : 0.66), 11) }],
  },
  box: {
    days: [0.5],
    series: [
      {
        role: 'sensor',
        values: sample((t) => (inside(t, [[0.18, 0.32], [0.68, 0.82]]) ? 0.7 : 0.22), 13),
      },
    ],
  },
  spike: {
    series: [
      {
        role: 'sensor',
        // One cell up, at once back.
        values: sample((t) => (Math.round(t * (POINTS - 1)) === POINTS / 2 ? 0.86 : 0.26), 17),
      },
    ],
  },
  overlay: {
    // The whole area rises evenly - near and far alike (rain, supply).
    series: (['far', 'neighbor', 'sensor'] as const).map((role, index) => ({
      role,
      values: sample(
        (t) => 0.14 + index * 0.1 + (t > 0.3 && t < 0.72 ? 0.32 : 0) * (t < 0.34 ? (t - 0.3) / 0.04 : 1),
        19 + index,
      ),
    })),
  },
  none: {
    // Noise and the daily cycle, no event.
    series: [
      { role: 'sensor', values: sample((t) => 0.42 + 0.09 * Math.sin(t * Math.PI * 6), 23, 0.035) },
    ],
  },
  corrupt: {
    series: [
      {
        role: 'sensor',
        // Frozen (the very same value), a drop to 0, a jump to the limit.
        values: sample((t) => {
          if (inside(t, [[0.5, 0.56]])) {
            return 0;
          }
          if (inside(t, [[0.78, 0.84]])) {
            return 1;
          }
          return 0.4 + 0.06 * Math.sin(t * 20);
        }, 29).map((value, index) => (index >= 14 && index < 40 ? 0.47 : value)),
      },
    ],
  },
};
