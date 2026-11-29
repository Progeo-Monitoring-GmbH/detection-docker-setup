import { describe, expect, it } from 'vitest';
import { ratioFactorOf, scaledBySensor, scaledRow } from './ratioScale';

describe('ratioFactorOf', () => {
  it("divides by a sensor's own threshold, else the location's", () => {
    const factorOf = ratioFactorOf(100, new Map([[1, 50]]))!;
    expect(factorOf(0)).toBe(1 / 100);
    expect(factorOf(1)).toBe(1 / 50);
  });

  it('stays in mV without the location threshold', () => {
    expect(ratioFactorOf(null, new Map([[1, 50]]))).toBeNull();
    expect(ratioFactorOf(0, null)).toBeNull();
  });
});

describe('scaledRow', () => {
  it('scales EP and WP of each sensor - |WP − EP| = 1 is its threshold', () => {
    const factorOf = ratioFactorOf(100, new Map([[1, 50]]))!;
    const row = scaledRow({ id: 1, samples: [10, 110, 20, 70], pair_abs_values: [100, 50] }, factorOf);
    const rounded = (values: number[] | undefined) => values?.map((value) => Number(value.toFixed(6)));
    expect(rounded(row.samples)).toEqual([0.1, 1.1, 0.4, 1.4]);
    // Both sensors exactly at their threshold.
    expect(rounded(row.pair_abs_values)).toEqual([1, 1]);
    expect(row.id).toBe(1);
  });

  it('scales per-sensor values such as noise masks alike', () => {
    expect(scaledBySensor([10, 10], ratioFactorOf(100, new Map([[1, 50]]))!)).toEqual([0.1, 0.2]);
  });
});
