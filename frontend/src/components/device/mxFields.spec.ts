import { describe, expect, it } from 'vitest';
import { fieldBySensor, isMxField, mxFieldsOf } from './mxFields';
import type { HeatLimitation } from './sensorHeatmapTypes';

const square: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];

describe('mxFieldsOf', () => {
  it('takes the fields among the heat limitations with their sensors', () => {
    const areas: HeatLimitation[] = [
      { id: 'a', name: 'mx 07', points: square, sensors: [{ pos: 7, at: [0.5, 0.5] }] },
      // Edited by hand: only the name links the sensors.
      { id: 'b', name: 'mx 08, mx 09', points: square },
      { id: 'c', name: 'Hauptdach', points: square },
      { id: 'd', name: 'mx 10', points: square, kind: 'cutout' },
    ];
    const fields = mxFieldsOf(areas);
    expect(fields.map((field) => [field.id, field.sensors])).toEqual([
      ['a', [7]],
      ['b', [8, 9]],
    ]);
    expect(fieldBySensor(fields).get(9)?.id).toBe('b');
    expect(mxFieldsOf(null)).toEqual([]);
  });

  it('knows a field by its name', () => {
    expect(isMxField({ name: 'mx 01, mx 02' })).toBe(true);
    expect(isMxField({ name: 'mx 01, Nord' })).toBe(false);
    expect(isMxField({ name: 'Auto 1' })).toBe(false);
  });
});
