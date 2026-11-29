import { describe, expect, it } from 'vitest';
import {
  formatOhm,
  formatRatio,
  formatReading,
  formatReadingOfThreshold,
  formatThreshold,
  mvToOhm,
  readingRatio,
} from './readingUnit';

describe('mvToOhm (as the M5: R = R_pulldown * (1000 / mV - 1))', () => {
  it('converts with the device pulldown', () => {
    // 100 kΩ pulldown, 500 mV: the sensor equals the pulldown.
    expect(mvToOhm(500, 136)).toBe(100_000);
    // 10 kΩ pulldown, 450 mV (the M5 start threshold): about 12.2 kΩ.
    expect(mvToOhm(450, 72)).toBeCloseTo(12_222, 0);
    expect(mvToOhm(100, 40)).toBe(9_000);
  });

  it('defaults to the 100 kΩ pulldown', () => {
    expect(mvToOhm(500)).toBe(100_000);
    expect(mvToOhm(500, null)).toBe(100_000);
  });

  it('is open (infinite) at 0 mV, a short at the reference, unknown otherwise', () => {
    expect(mvToOhm(0, 136)).toBe(Infinity);
    expect(mvToOhm(1000, 136)).toBe(0);
    expect(mvToOhm(null, 136)).toBeNull();
    // 8 = pulldown switched off: no resistance to compute.
    expect(mvToOhm(500, 8)).toBeNull();
  });
});

describe('formatting', () => {
  it('shows ratios with two decimals, large ones without', () => {
    expect(formatRatio(0.873, 'en')).toBe('0.87x');
    expect(formatRatio(0.873, 'de')).toBe('0,87x');
    expect(formatRatio(12.4, 'de')).toBe('12x');
    expect(formatRatio(null)).toBe('–');
  });

  it('shows resistances in Ω, kΩ or MΩ', () => {
    expect(formatOhm(850, 'de')).toBe('850 Ω');
    expect(formatOhm(12_345, 'de')).toBe('12,3 kΩ');
    expect(formatOhm(250_000, 'de')).toBe('250 kΩ');
    expect(formatOhm(1_250_000, 'de')).toBe('1,25 MΩ');
    expect(formatOhm(Infinity)).toBe('∞ Ω');
  });

  it('shows a reading as its ratio to the threshold - none without one', () => {
    expect(readingRatio(150, 100)).toBe(1.5);
    expect(readingRatio(150, 0)).toBeNull();
    expect(formatReading(150, { unit: 'ratio', threshold: 100, language: 'de' })).toBe('1,50x');
    expect(formatReading(150, { unit: 'ratio', threshold: null })).toBe('–');
  });

  it('shows staff the reading in mV or Ω', () => {
    expect(formatReading(523.4, { unit: 'mv', language: 'de' })).toBe('523 mV');
    expect(formatReading(500, { unit: 'ohm', pulldown: 136, language: 'de' })).toBe('100 kΩ');
  });

  it('shows the threshold as 1,00x, staff in its unit', () => {
    expect(formatThreshold(600, { unit: 'ratio', language: 'de' })).toBe('1,00x');
    expect(formatThreshold(600, { unit: 'mv', language: 'de' })).toBe('600 mV');
  });

  it('shows a reading next to its threshold', () => {
    expect(formatReadingOfThreshold(523, { unit: 'ratio', threshold: 600, language: 'de' })).toBe('0,87x');
    expect(formatReadingOfThreshold(523, { unit: 'mv', threshold: 600, language: 'de' })).toBe('523 / 600 mV');
    expect(formatReadingOfThreshold(500, { unit: 'ohm', threshold: 900, pulldown: 136, language: 'de' })).toBe(
      '100 kΩ / 11,1 kΩ',
    );
  });
});
