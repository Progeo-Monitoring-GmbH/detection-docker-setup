import i18next from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import { heatColorAt, heatColorTable } from './heatmapCanvas';
import type { ChartLayout, PlotSensor } from './heatmapChart';
import {
  fieldReading,
  fieldScaleOf,
  formatFieldReading,
  heatNormalization,
  colorBarOf,
  poweredMark,
  heatReadout,
  readingColor,
  scaleTitle,
  sensorTexter,
  thresholdMarks,
  type FieldScale,
} from './heatmapScale';

const t = (key: string) => `<${key}>`;

// Numbers follow the user's language (numberFormat.ts) - English here.
beforeAll(async () => {
  await i18next.changeLanguage('en');
});

const HUMIDITY: FieldScale = {
  range: { min: 40, max: 60 },
  unit: '%',
  decimals: 1,
};

const sensor = (pos: number, series: Array<number | null>): PlotSensor => ({
  pos,
  nx: null,
  ny: null,
  x: 0,
  y: 0,
  xEnd: null,
  yEnd: null,
  series,
  threshold: null,
  name: null,
  device: null,
  label: null,
});

describe('field readings', () => {
  it('maps a grid value (0..1) onto the scale and formats it with its unit', () => {
    expect(fieldReading(HUMIDITY, 0)).toBe(40);
    expect(fieldReading(HUMIDITY, 0.25)).toBe(45);
    expect(formatFieldReading(HUMIDITY, 45)).toBe('45.0 %');
    expect(formatFieldReading({ ...HUMIDITY, unit: '', decimals: 2 }, 3)).toBe(
      '3.00',
    );
  });

  it('spans the readings of every frame in field mode only', () => {
    const sensors = [sensor(1, [41.5, 50]), sensor(2, [null, 58.2])];
    expect(fieldScaleOf(sensors, null, 1)).toBeNull();
    const scale = fieldScaleOf(sensors, '%', 1)!;
    expect(scale).toMatchObject({ unit: '%', decimals: 1 });
    expect(scale.range.min).toBeLessThanOrEqual(41.5);
    expect(scale.range.max).toBeGreaterThanOrEqual(58.2);
  });

  it('falls back to 0..1 without readings', () => {
    expect(fieldScaleOf([sensor(1, [null])], '°C', 1)?.range).toEqual({
      min: 0,
      max: 1,
    });
  });
});

describe('heatNormalization', () => {
  const base = {
    fieldMode: false,
    normalize: false,
    profile: 'diff' as const,
    forceNormalize: false,
  };

  it('scales |WP - EP| against the threshold unless staff normalize', () => {
    expect(heatNormalization(base)).toEqual({
      forced: false,
      normalized: false,
    });
    expect(heatNormalization({ ...base, normalize: true })).toEqual({
      forced: false,
      normalized: true,
    });
  });

  it('always normalizes profiles without a threshold and forced heat', () => {
    expect(heatNormalization({ ...base, profile: 'wp' })).toEqual({
      forced: true,
      normalized: true,
    });
    expect(heatNormalization({ ...base, forceNormalize: true })).toEqual({
      forced: true,
      normalized: true,
    });
  });

  it('never normalizes a field', () => {
    expect(
      heatNormalization({
        ...base,
        fieldMode: true,
        normalize: true,
        profile: 'sum',
      }).normalized,
    ).toBe(false);
  });
});

describe('thresholdMarks', () => {
  const base = {
    absoluteScale: 400,
    threshold: 100,
    profile: 'diff' as const,
    forceNormalize: false,
  };

  it('marks the alarm threshold on the absolute scale of |WP - EP|', () => {
    expect(thresholdMarks(base)).toEqual([0.25]);
  });

  it('marks nothing on a relative scale, without threshold or for other values', () => {
    expect(thresholdMarks({ ...base, absoluteScale: null })).toEqual([]);
    expect(thresholdMarks({ ...base, threshold: null })).toEqual([]);
    expect(thresholdMarks({ ...base, profile: 'ep' })).toEqual([]);
    expect(thresholdMarks({ ...base, forceNormalize: true })).toEqual([]);
  });
});

describe('scaleTitle', () => {
  const base = {
    fieldScale: null,
    heatTitle: undefined,
    profile: 'diff' as const,
    absoluteScale: null,
    t,
  };

  it('prefers the unit, then the given title, then the profile', () => {
    expect(
      scaleTitle({ ...base, fieldScale: HUMIDITY, heatTitle: 'Change' }),
    ).toBe('%');
    expect(scaleTitle({ ...base, heatTitle: 'Change', profile: 'wp' })).toBe(
      'Change',
    );
    expect(scaleTitle({ ...base, profile: 'wp' })).toBe('<heatmap_profile_wp>');
  });

  it('names the absolute scale by its unit, else the ratio to the threshold', () => {
    expect(scaleTitle({ ...base, absoluteScale: 300 })).toBe(
      '<heatmap_scale_unit>',
    );
    expect(scaleTitle(base)).toBe('<heatmap_ratio_title>');
  });
});

describe('colorBarOf', () => {
  it('ends the threshold scale at the real top - with the turns it reaches: 0.8x, 1x, 2x', () => {
    // The period's highest reading: 2.5x the threshold.
    const bar = colorBarOf('ratio', null, null, 1, 2.5);
    expect(bar.ticks).toEqual([
      { at: 0, label: '0x' },
      { at: 0.8 / 2.5, label: '0.8x' },
      { at: 1 / 2.5, label: '1x' },
      { at: 2 / 2.5, label: '2x' },
      { at: 1, label: '2.5x' },
    ]);
    // Linear: the bar shows the heat of its point.
    expect(bar.heatAt(0.4)).toBe(0.4);
  });

  it('leaves out the ranges that do not occur - capped at 1x', () => {
    // Up to 1.5x: no 2x, no violet.
    expect(colorBarOf('ratio', null, null, 1, 1.5).ticks.map((tick) => tick.label)).toEqual(['0x', '0.8x', '1x', '1.5x']);
    // Everything calm: the scale ends at the threshold.
    expect(colorBarOf('ratio', null, null, 1, 1).ticks.map((tick) => tick.label)).toEqual(['0x', '0.8x', '1x']);
    // A tick right below the top would overlap it: it goes.
    expect(colorBarOf('ratio', null, null, 1, 2.06).ticks.map((tick) => tick.label)).toEqual(['0x', '0.8x', '1x', '2.1x']);
  });

  it('reads the threshold scale in mV on the absolute scale', () => {
    // Top 500 mV = 2.5x a threshold of 200 mV.
    const labels = colorBarOf('ratio', null, 500, 1, 2.5).ticks.map((tick) => tick.label);
    expect(labels).toEqual(['0.0', '160', '200', '400', '500']);
  });

  it('labels the linear scales with readings, mV, or the share of the top', () => {
    expect(colorBarOf('linear', HUMIDITY, null).ticks[1]).toEqual({ at: 0.2, label: '44.0' });
    expect(colorBarOf('linear', null, 300).ticks[5]).toEqual({ at: 1, label: '300' });
    expect(colorBarOf('linear', null, null).ticks[2].label).toBe('40 %');
    expect(colorBarOf('linear', null, null).heatAt(0.3)).toBe(0.3);
  });

  it('spaces its ticks evenly with a Potenzierungsfaktor - each the value there, as in the template', () => {
    // The template: Potenz 6.6 up to 268.6 mV - a quarter of the bar is 81 % of the top.
    const bar = colorBarOf('linear', null, 268.6, 6.6);
    expect(bar.ticks.map((tick) => tick.at)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(bar.heatAt(0.25)).toBeCloseTo(0.25 ** (1 / 6.6), 6);
    expect(bar.heatAt(0.25) * 268.6).toBeCloseTo(217.7, 1);
    expect(bar.heatAt(1)).toBe(1);
    expect(bar.ticks[4].label).toBe(colorBarOf('linear', null, 268.6).ticks[5].label);
  });

  it('moves the threshold ticks to where the Potenzierungsfaktor puts their colours', () => {
    const bar = colorBarOf('ratio', null, null, 2, 2.5);
    // Bar position = (ratio / top) ^ exponent - 0.8x (0.10) would overlap 1x (0.16).
    expect(bar.ticks.map((tick) => tick.label)).toEqual(['0x', '1x', '2x', '2.5x']);
    expect(bar.ticks[1].at).toBeCloseTo((1 / 2.5) ** 2);
    expect(bar.heatAt((1 / 2.5) ** 2)).toBeCloseTo(1 / 2.5);
    // Crowded at the bottom with a large factor: the overlapping ticks go.
    const steep = colorBarOf('ratio', null, null, 8, 2.5).ticks.map((tick) => tick.label);
    expect(steep[steep.length - 1]).toBe('2.5x');
    expect(steep).not.toContain('0.8x');
  });

  it('keeps the field scale and a factor of 1 as they were', () => {
    expect(colorBarOf('field', HUMIDITY, null, 6.6).ticks).toEqual(colorBarOf('field', HUMIDITY, null).ticks);
    expect(colorBarOf('field', HUMIDITY, null, 6.6).heatAt(0.3)).toBe(0.3);
    expect(colorBarOf('linear', null, null, 1).ticks).toEqual(colorBarOf('linear', null, null).ticks);
  });
});

describe('poweredMark', () => {
  it('moves a mark to where the factor puts its colour', () => {
    expect(poweredMark(0.5)).toBe(0.5);
    expect(poweredMark(0.5, 2)).toBe(0.25);
    expect(poweredMark(0, 6.6)).toBe(0);
  });
});

describe('heatReadout', () => {
  it('reads a field with its unit, the absolute scale in mV, else the ratio to the threshold', () => {
    expect(
      heatReadout(0.5, { fieldScale: HUMIDITY, absoluteScale: null, t }),
    ).toBe('50.0 %');
    expect(heatReadout(0.5, { fieldScale: null, absoluteScale: 300, t })).toBe(
      '<heatmap_heat> 150 <heatmap_scale_unit>',
    );
    // Heat 1 is the real top - here 2.5x the threshold.
    expect(
      heatReadout(0.5, { fieldScale: null, absoluteScale: null, topRatio: 2.5, t }),
    ).toBe('1.25x <heatmap_ratio_readout>');
  });
});

describe('sensorTexter', () => {
  const layout = {
    sensors: [
      { pos: 3, label: 'Klima Nord', name: 'Nord' },
      { pos: 4, label: null, name: 'Süd' },
      { pos: 5, label: null, name: null },
    ],
  } as unknown as ChartLayout;

  it('names devices in field mode, numbers sensors otherwise', () => {
    const fieldText = sensorTexter(layout, true);
    expect([0, 1, 2].map(fieldText)).toEqual(['Klima Nord', 'Süd', '5']);
    expect([0, 1, 2].map(sensorTexter(layout, false))).toEqual(['3', '4', '5']);
  });

  it('names the sensors with `names` (staff), the number without a name', () => {
    expect([0, 1, 2].map(sensorTexter(layout, false, true))).toEqual(['Nord', 'Süd', '5']);
  });
});

describe('readingColor', () => {
  const table = heatColorTable();

  it('colours a reading by its place on the field scale', () => {
    expect(readingColor(table, { min: 40, max: 60 }, 50)).toBe(
      heatColorAt(table, 0.5),
    );
  });

  it('has no colour without a range or for a flat one', () => {
    expect(readingColor(table, undefined, 50)).toBeUndefined();
    expect(readingColor(table, { min: 50, max: 50 }, 50)).toBeUndefined();
  });
});
