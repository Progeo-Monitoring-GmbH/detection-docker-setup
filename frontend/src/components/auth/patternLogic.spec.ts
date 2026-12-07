import { describe, expect, it } from 'vitest';
import { extendPattern, pointAt, pointBetween, pointCentre } from './patternLogic';

// 0 1 2
// 3 4 5
// 6 7 8

describe('pointBetween', () => {
  it('finds the point a straight stroke crosses', () => {
    expect(pointBetween(0, 2)).toBe(1);
    expect(pointBetween(0, 6)).toBe(3);
    expect(pointBetween(0, 8)).toBe(4);
    expect(pointBetween(2, 6)).toBe(4);
    expect(pointBetween(7, 1)).toBe(4);
  });

  it('finds none between neighbours and on knight moves', () => {
    expect(pointBetween(0, 1)).toBeNull();
    expect(pointBetween(0, 4)).toBeNull();
    expect(pointBetween(0, 5)).toBeNull();
    expect(pointBetween(0, 7)).toBeNull();
  });
});

describe('extendPattern', () => {
  it('adds a point once', () => {
    expect(extendPattern([], 4)).toEqual([4]);
    expect(extendPattern([4], 5)).toEqual([4, 5]);
    const points = [4, 5];
    expect(extendPattern(points, 4)).toBe(points);
  });

  it('takes the crossed free point along', () => {
    expect(extendPattern([0], 2)).toEqual([0, 1, 2]);
    expect(extendPattern([0], 8)).toEqual([0, 4, 8]);
  });

  it('passes over a point that is used already', () => {
    expect(extendPattern([1, 0], 2)).toEqual([1, 0, 2]);
  });

  it('ignores what is no point', () => {
    const points = [0];
    expect(extendPattern(points, 9)).toBe(points);
    expect(extendPattern(points, -1)).toBe(points);
  });
});

describe('pointAt', () => {
  it('finds a point around its centre only', () => {
    const size = 300;
    for (let point = 0; point < 9; point += 1) {
      const { x, y } = pointCentre(point, size);
      expect(pointAt(x, y, size)).toBe(point);
      expect(pointAt(x + 20, y - 20, size)).toBe(point);
    }
    // Where four cells meet, and half way between 0 and 3: no point.
    expect(pointAt(100, 100, size)).toBeNull();
    expect(pointAt(50, 100, size)).toBeNull();
  });

  it('finds nothing outside the pad', () => {
    expect(pointAt(-1, 50, 300)).toBeNull();
    expect(pointAt(50, 300, 300)).toBeNull();
    expect(pointAt(50, 50, 0)).toBeNull();
  });
});
