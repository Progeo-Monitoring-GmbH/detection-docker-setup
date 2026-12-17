import { describe, expect, it } from 'vitest';
import {
  EMPTY_MARKERS,
  addReference,
  addSuspect,
  angleTowards,
  assignSuspect,
  dimensionsOf,
  moveReference,
  normalAngle,
  placeLabels,
  removeReference,
  removeSuspect,
  updateReference,
} from './heatmapV2Markers';

describe('heatmap v2 markers (spec 9)', () => {
  it('numbers references and suspected spots, a new reference becomes active', () => {
    let m = addReference(EMPTY_MARKERS, { x: 0, y: 0 }, '');
    m = addReference(m, { x: 5, y: 0 }, '  Tor Nord ');
    m = addSuspect(m, { x: 1, y: 1 }, '', 1);
    expect(m.refs.map((r) => r.id)).toEqual([1, 2]);
    expect(m.refs[1].name).toBe('Tor Nord');
    expect(m.active).toBe(2);
    expect(m.suspects[0]).toMatchObject({ id: 1, ref: 1, name: '' });
  });

  it('dimensions along X, then along Y - positive, with the spot id, on 5 cm', () => {
    let m = addReference(EMPTY_MARKERS, { x: 10, y: 10 }, '');
    m = addSuspect(m, { x: 13.02, y: 6 }, '', 1);
    const [dx, dy] = dimensionsOf(m);
    expect(dx).toMatchObject({ axis: 'x', text: 'V1: 3.00 m', from: { x: 10, y: 10 } });
    expect(dx.to.x).toBeCloseTo(13.02);
    expect(dx.to.y).toBeCloseTo(10);
    expect(dy).toMatchObject({ axis: 'y', text: 'V1: 4.00 m' });
    expect(dy.length).toBeCloseTo(4);
    // X line on the far side from the spot (spot below: line above), Y line away from B.
    expect(dx.normal.y).toBeCloseTo(1);
    expect(dy.normal.x).toBeCloseTo(1);
  });

  it('turns the axes counter-clockwise and leaves out stretches of 0.00 m', () => {
    let m = addReference(EMPTY_MARKERS, { x: 0, y: 0 }, '');
    m = updateReference(m, 1, { angle: 90 });
    m = addSuspect(m, { x: 0, y: 2.5 }, 'Riss', 1);
    const dims = dimensionsOf(m);
    expect(dims).toHaveLength(1);
    expect(dims[0]).toMatchObject({ axis: 'x', text: 'Riss: 2.50 m' });
  });

  it('moving a reference keeps its spots and re-measures', () => {
    let m = addReference(EMPTY_MARKERS, { x: 0, y: 0 }, '');
    m = addSuspect(m, { x: 4, y: 3 }, '', 1);
    m = moveReference(m, 1, { x: 1, y: 1 });
    expect(m.suspects[0]).toMatchObject({ x: 4, y: 3 });
    expect(dimensionsOf(m).map((d) => d.text)).toEqual(['V1: 3.00 m', 'V1: 2.00 m']);
  });

  it('removing a used reference keeps its spots without dimensions', () => {
    let m = addReference(EMPTY_MARKERS, { x: 0, y: 0 }, '');
    m = addReference(m, { x: 9, y: 9 }, '');
    m = addSuspect(m, { x: 4, y: 3 }, '', 2);
    m = { ...m, offsets: { 'D1:x': { dx: 3, dy: 0 }, 'B2:label': { dx: 1, dy: 1 }, 'B1:label': { dx: 2, dy: 2 } } };
    m = removeReference(m, 2);
    expect(m.suspects[0].ref).toBeNull();
    expect(m.active).toBe(1);
    expect(Object.keys(m.offsets)).toEqual(['B1:label']);
    expect(dimensionsOf(m)).toEqual([]);
    m = assignSuspect(m, 1, 1);
    expect(dimensionsOf(m)).toHaveLength(2);
    expect(removeSuspect(m, 1).suspects).toEqual([]);
  });

  it('aligns towards a point, Shift snaps to 5°', () => {
    expect(angleTowards({ x: 0, y: 0 }, { x: 1, y: 1 }, false)).toBeCloseTo(45);
    expect(angleTowards({ x: 0, y: 0 }, { x: -1, y: 0.1 }, true)).toBe(175);
    expect(angleTowards({ x: 0, y: 0 }, { x: -1, y: -0.01 }, true)).toBe(180);
    expect(normalAngle(270)).toBe(-90);
    expect(normalAngle(-180)).toBe(180);
  });

  it('places labels on the first free candidate', () => {
    const placed = placeLabels(
      [
        { key: 'a', w: 10, h: 4, candidates: [{ x: 0, y: 0 }] },
        { key: 'b', w: 10, h: 4, candidates: [{ x: 2, y: 0 }, { x: 2, y: 10 }] },
        { key: 'c', w: 10, h: 4, candidates: [{ x: 50, y: 50 }, { x: 0, y: 30 }] },
      ],
      [{ x: 45, y: 45, w: 10, h: 10 }],
    );
    expect(placed.get('a')).toEqual({ x: 0, y: 0 });
    expect(placed.get('b')).toEqual({ x: 2, y: 10 });
    expect(placed.get('c')).toEqual({ x: 0, y: 30 });
  });

  it('keeps labels inside the visible part', () => {
    const bounds = { x: 0, y: 0, w: 100, h: 100 };
    const placed = placeLabels(
      [
        { key: 'cut', w: 20, h: 4, candidates: [{ x: 95, y: 50 }, { x: 70, y: 50 }] },
        { key: 'none', w: 20, h: 4, candidates: [{ x: 200, y: 50 }, { x: 300, y: 50 }] },
      ],
      [],
      bounds,
    );
    expect(placed.get('cut')).toEqual({ x: 70, y: 50 });
    expect(placed.get('none')).toEqual({ x: 200, y: 50 });
  });
});
