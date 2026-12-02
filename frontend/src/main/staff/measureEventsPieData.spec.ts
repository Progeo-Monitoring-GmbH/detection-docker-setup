import { describe, expect, it } from 'vitest';
import { clickedClass, pieSlices } from './measureEventsPieData';

const summary = (by_class: Record<string, number>) => ({
  total: 0,
  reviewed: 0,
  by_class,
});

describe('pieSlices', () => {
  it('keeps the classes with events in the fixed class order', () => {
    expect(pieSlices(summary({ box: 2, leak: 5, step: 0 }))).toEqual([
      { cls: 'leak', count: 5 },
      { cls: 'box', count: 2 },
    ]);
  });

  it('has no slices without a summary', () => {
    expect(pieSlices(null)).toEqual([]);
  });
});

describe('clickedClass', () => {
  const slices = pieSlices(summary({ leak: 5, box: 2 }));

  it('reads the class from the point customdata', () => {
    expect(clickedClass([{ customdata: 'box' }], slices)).toBe('box');
  });

  it('falls back to the slice at the point index', () => {
    expect(clickedClass([{ pointNumber: 1 }], slices)).toBe('box');
  });

  it('is null for no point, an unknown class or an index past the slices', () => {
    expect(clickedClass(undefined, slices)).toBeNull();
    expect(clickedClass([], slices)).toBeNull();
    expect(clickedClass([{ customdata: 'nonsense' }], slices)).toBeNull();
    expect(clickedClass([{ pointNumber: 9 }], slices)).toBeNull();
  });
});
