import { describe, expect, it } from 'vitest';
import { drawHeat, markerState, type Scene } from './heatmapScene';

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

/** A 2D context that records its calls (name and arguments). */
const recordingContext = () => {
  const calls: Array<[string, unknown[]]> = [];
  const ctx = new Proxy(
    {},
    { get: (_, name) => (...args: unknown[]) => calls.push([String(name), args]) },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
};

const LEFT: Array<[number, number]> = [[0, 0], [50, 0], [50, 100], [0, 100]];
const RIGHT: Array<[number, number]> = [[50, 0], [100, 0], [100, 100], [50, 100]];

const heatScene = (areaCanvases: HTMLCanvasElement[] | null) =>
  ({
    layout: { world: { width: 100, height: 100 }, heatRect: { left: 0, top: 0, right: 100, bottom: 100 } },
    limits: [LEFT, RIGHT],
    cutouts: [],
    areaCanvases,
  }) as unknown as Scene;

describe('drawHeat', () => {
  const whole = { id: 'whole' } as unknown as HTMLCanvasElement;
  const left = { id: 'left' } as unknown as HTMLCanvasElement;
  const right = { id: 'right' } as unknown as HTMLCanvasElement;

  it('draws each heat limitation on its own, clipped to its own outline', () => {
    const { ctx, calls } = recordingContext();
    drawHeat(ctx, heatScene([left, right]), whole);

    const drawn = calls.filter(([name]) => name === 'drawImage').map(([, args]) => args[0]);
    expect(drawn).toEqual([left, right]);
    // Per area: its own path (4 corners: moveTo + 3 lineTo), clipped, drawn, restored.
    const names = calls.map(([name]) => name);
    const area = ['save', 'beginPath', 'moveTo', 'lineTo', 'lineTo', 'lineTo', 'closePath', 'clip', 'drawImage', 'restore'];
    expect(names).toEqual([...area, ...area]);
    const starts = calls.filter(([name]) => name === 'moveTo').map(([, args]) => args);
    expect(starts).toEqual([LEFT[0], RIGHT[0]]);
  });

  it('without an image per area draws the one heat image within all outlines', () => {
    const { ctx, calls } = recordingContext();
    drawHeat(ctx, heatScene(null), whole);

    expect(calls.filter(([name]) => name === 'drawImage').map(([, args]) => args[0])).toEqual([whole]);
    expect(calls.filter(([name]) => name === 'moveTo')).toHaveLength(2);
    expect(calls.filter(([name]) => name === 'clip')).toHaveLength(1);
  });
});
