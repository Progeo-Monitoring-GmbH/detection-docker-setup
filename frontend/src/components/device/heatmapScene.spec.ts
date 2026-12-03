import { describe, expect, it } from 'vitest';
import { markerState, type Scene } from './heatmapScene';

/** A scene of three sensors (threshold 100) reading 50, 150 and nothing -
 * only what markerState reads. */
const scene = (showHeat: boolean | undefined, disabled = false) =>
  ({
    showHeat,
    layout: {
      sensors: [
        { threshold: 100, disabled },
        { threshold: 100, disabled: false },
        { threshold: 100, disabled: false },
        { threshold: null, disabled: false },
      ],
    },
    frame: { values: [50, 150, Number.NaN, 500] },
  }) as unknown as Scene;

describe('markerState', () => {
  it('without the heat: binary - green under, red over the threshold', () => {
    expect(markerState(scene(false), 0)).toBe('under');
    expect(markerState(scene(false), 1)).toBe('over');
  });

  it('with the heat: only the sensors over their threshold stand out', () => {
    expect(markerState(scene(true), 0)).toBeNull();
    expect(markerState(scene(undefined), 0)).toBeNull();
    expect(markerState(scene(true), 1)).toBe('over');
  });

  it('keeps disabled sensors gray and those without reading or threshold neutral', () => {
    expect(markerState(scene(false, true), 0)).toBe('disabled');
    expect(markerState(scene(false), 2)).toBeNull();
    expect(markerState(scene(false), 3)).toBeNull();
  });
});
