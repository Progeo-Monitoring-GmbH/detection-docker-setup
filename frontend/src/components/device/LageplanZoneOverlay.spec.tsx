// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axiosConfig from '../../axiosConfig';
import LageplanZoneOverlay, {
  alignedFraction,
  convexHull,
  segmentPadding,
  type LageplanOverlayMode,
  type LageplanZonePoint,
} from './LageplanZoneOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // CursorTooltip measures itself; jsdom has no ResizeObserver.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const point = (pos: number, x: number, y: number, name: string | null, value = 10): LageplanZonePoint => ({
  pos,
  x,
  y,
  name,
  value,
  threshold: 100,
  meters: [x * 40, y * 30],
});

const POINTS = [point(1, 0.2, 0.25, 'Hauptdach', 12), point(2, 0.6, 0.25, 'Hauptdach', 80), point(3, 0.8, 0.7, null)];

const render = (
  imageUrl: string | null = null,
  mode?: LageplanOverlayMode,
  points: LageplanZonePoint[] = POINTS,
) => {
  act(() => {
    root.render(<LageplanZoneOverlay imageUrl={imageUrl} points={points} height={300} mode={mode} />);
  });
};

const overlay = () => container.querySelector('svg')!;

const hover = (element: Element) => {
  vi.spyOn(container.firstElementChild as HTMLElement, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 300,
  } as DOMRect);
  act(() => {
    element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 200, clientY: 150 }));
  });
};

describe('LageplanZoneOverlay alignment', () => {
  it('uses the natural size of the plan image as coordinate system', async () => {
    vi.spyOn(axiosConfig, 'perform_get').mockImplementation(async (_auth, _url, onSuccess) => {
      onSuccess({ data: new Blob(['png'], { type: 'image/png' }) });
    });
    render('media/uploads/lageplan/demo_smartex_is.png');
    await vi.waitFor(() => expect(container.querySelector('img')).not.toBeNull());

    const image = container.querySelector('img')!;
    Object.defineProperty(image, 'naturalWidth', { value: 1600 });
    Object.defineProperty(image, 'naturalHeight', { value: 1200 });
    act(() => {
      image.dispatchEvent(new Event('load'));
    });

    expect(overlay().getAttribute('viewBox')).toBe('0 0 1600 1200');
    // nx/ny on the 1600x1200 image - not squeezed into a square
    // (the unnamed single point is drawn first, then the zone).
    const centres = Array.from(container.querySelectorAll('[data-testid="zone-point"]')).map(
      (circle) => [circle.getAttribute('cx'), circle.getAttribute('cy')],
    );
    expect(centres).toEqual([['1280', '840'], ['320', '300'], ['960', '300']]);
  });
});

describe('LageplanZoneOverlay tooltips', () => {
  it('shows the sensor tooltip when hovering a sensor of no line', () => {
    render(null, 'lines', [...POINTS.slice(0, 2), point(3, 0.8, 0.7, null, 55)]);
    hover(container.querySelectorAll('[data-testid="zone-point"]')[0]);
    expect(container.textContent).toContain('Sensor #3');
    // Customers: the reading as its ratio to the threshold (55 of 100), no threshold row.
    expect(container.textContent).toContain('0.55x');
    expect(container.textContent).not.toContain('Threshold');
  });

  it('shows the line when hovering one of its sensors', () => {
    render();
    hover(container.querySelectorAll('[data-testid="zone-point"]')[1]);
    expect(container.textContent).toContain('#1, #2');
    expect(container.textContent).toContain('80 (#2)');
  });

  it('colours every sensor of a line by its strongest one, all red-rimmed above the threshold', () => {
    render(null, 'lines', [point(1, 0.2, 0.25, 'Dachmitte', 12), point(2, 0.6, 0.25, 'Dachmitte', 368), point(3, 0.8, 0.7, null, 5)]);
    const markers = [...container.querySelectorAll('circle:not([data-testid])')];
    const [single, ...line] = markers;
    expect(line).toHaveLength(2);
    expect(new Set(line.map((marker) => marker.getAttribute('fill'))).size).toBe(1);
    expect(line.every((marker) => marker.getAttribute('stroke') === '#dc2626')).toBe(true);
    expect(single.getAttribute('stroke')).toBe('#ffffff');
  });

  it('shows the zone tooltip with its highest sensor when hovering a line', () => {
    render();
    hover(container.querySelector('[data-testid="zone-line"]')!);
    expect(container.textContent).toContain('#1, #2');
    expect(container.textContent).toContain('80 (#2)');
  });

  it('joins the points of an explicit group into a line, whatever their names', () => {
    render(null, 'lines', [
      { ...point(1, 0.2, 0.2, 'Attika'), group: 'row-0', groupLabel: null },
      { ...point(2, 0.5, 0.2, null), group: 'row-0', groupLabel: null },
      { ...point(3, 0.2, 0.6, 'RLT'), group: 'row-1', groupLabel: null },
    ]);
    expect(container.querySelectorAll('[data-testid="zone-line"]')).toHaveLength(1);
    // No group labels for rows.
    expect(container.querySelector('text')).toBeNull();
  });

  it('hides the tooltip when the cursor leaves', () => {
    render();
    const target = container.querySelectorAll('[data-testid="zone-point"]')[0]; // #3, on no line
    hover(target);
    expect(container.textContent).toContain('Sensor #3');
    act(() => {
      target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: container }));
    });
    expect(container.textContent).not.toContain('Sensor #3');
  });
});

describe('LageplanZoneOverlay segments', () => {
  it('draws one area per zone, coloured by its highest value, red-rimmed when over the threshold', () => {
    render(null, 'segments', [...POINTS, point(4, 0.4, 0.5, 'Hauptdach', 150)]);
    const segments = container.querySelectorAll('[data-testid="zone-segment"]');
    // The unnamed sensor and the zone.
    expect(segments).toHaveLength(2);
    expect(segments[0].querySelectorAll('path')).toHaveLength(1);
    expect(segments[1].querySelectorAll('path')).toHaveLength(2);
    expect(segments[1].querySelector('path')!.getAttribute('fill')).toBe('#dc2626');
    expect(container.querySelector('[data-testid="zone-line"]')).toBeNull();
    expect(container.textContent).toContain('Hauptdach');
  });

  it('draws a measuring field read from the plan as its own outline (mx-va)', () => {
    const shape: Array<[number, number]> = [[0.1, 0.1], [0.5, 0.1], [0.5, 0.4], [0.1, 0.4]];
    const inField = (pos: number, x: number, value: number) => ({
      ...point(pos, x, 0.25, `mx 0${pos}`, value),
      group: 'field-a',
      groupLabel: 'mx 01, mx 02',
      shape,
    });
    render(null, 'segments', [inField(1, 0.2, 12), inField(2, 0.4, 150)]);
    const segments = container.querySelectorAll('[data-testid="zone-segment"]');
    expect(segments).toHaveLength(1);
    expect(segments[0].getAttribute('data-field')).toBe('true');
    const outline = segments[0].querySelector('path')!;
    // The field's corners on the (1 x 1, no image yet) plan - not the hull around its sensors.
    expect(outline.getAttribute('d')).toBe('M 0.1 0.1 L 0.5 0.1 L 0.5 0.4 L 0.1 0.4 Z');
    // mx 02 is over its threshold: the field is red-rimmed.
    expect(outline.getAttribute('stroke')).toBe('#dc2626');
    expect(container.textContent).toContain('mx 01, mx 02');
  });

  it('hides the dots and the labels with the display controls - the sensors stay hoverable', () => {
    render(null, 'segments');
    const toggle = (part: string) =>
      act(() => (container.querySelector(`[data-testid="lageplan-zone-display-${part}"]`) as HTMLElement).click());
    expect(container.querySelectorAll('.lageplan-zone-dot')).toHaveLength(3);
    expect(container.querySelector('text')?.textContent).toBe('Hauptdach');
    // Its own tooltip: here the labels are the zones' names, not sensor numbers.
    expect(
      container.querySelector('[data-testid="lageplan-zone-display-labels"]')!.getAttribute('title'),
    ).toBe('Show the names of the fields, zones and lines');

    toggle('dots');
    toggle('labels');
    expect(container.querySelectorAll('.lageplan-zone-dot')).toHaveLength(0);
    expect(container.querySelector('text')).toBeNull();
    expect(container.querySelectorAll('[data-testid="zone-point"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-testid="zone-segment"]')).toHaveLength(2);

    toggle('dots');
    expect(container.querySelectorAll('.lageplan-zone-dot')).toHaveLength(3);
  });

  it('shows the zone tooltip when hovering a segment', () => {
    render(null, 'segments');
    hover(container.querySelectorAll('[data-testid="zone-segment"]')[1].querySelector('path')!);
    expect(container.textContent).toContain('#1, #2');
    expect(container.textContent).toContain('80 (#2)');
  });
});

describe('LageplanZoneOverlay points', () => {
  it('keeps every sensor on its own, labelled with its name', () => {
    render(null, 'points', [point(1, 0.2, 0.2, 'Bad Dusche'), point(2, 0.5, 0.2, 'Bad Dusche'), point(3, 0.7, 0.7, null)]);
    expect(container.querySelector('[data-testid="zone-line"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="zone-point"]')).toHaveLength(3);
    expect(Array.from(container.querySelectorAll('text')).map((text) => text.textContent)).toEqual([
      'Bad Dusche',
      'Bad Dusche',
    ]);
  });

  it('names the sensor in its tooltip', () => {
    render(null, 'points', [point(7, 0.2, 0.2, 'Bad Dusche', 42)]);
    hover(container.querySelector('[data-testid="zone-point"]')!);
    expect(container.textContent).toContain('Bad Dusche (#7)');
  });

  it('draws a disabled sensor gray and never red-rimmed, whatever it reads', () => {
    render(null, 'points', [{ ...point(1, 0.2, 0.2, 'Aus', 368), disabled: true }, point(2, 0.6, 0.2, 'An', 368)]);
    const [off, on] = [...container.querySelectorAll('circle:not([data-testid])')];
    expect(off.getAttribute('fill')).toBe('#c9c8c2');
    expect(off.getAttribute('stroke')).not.toBe('#dc2626');
    expect(on.getAttribute('stroke')).toBe('#dc2626');
    hover(container.querySelector('[data-testid="zone-point"]')!);
    expect(container.textContent).toContain('disabled');
  });

  it('colours a line by its enabled sensors - a disabled one does not make it red', () => {
    render(null, 'lines', [
      point(1, 0.2, 0.25, 'Dachmitte', 12),
      { ...point(2, 0.6, 0.25, 'Dachmitte', 368), disabled: true },
    ]);
    const line = [...container.querySelectorAll('circle:not([data-testid])')];
    expect(line.some((marker) => marker.getAttribute('stroke') === '#dc2626')).toBe(false);
  });
});

describe('LageplanZoneOverlay dm bands', () => {
  const band = (pos: number, value: number, end: [number, number] | null): LageplanZonePoint => ({
    ...point(pos, 0.1, 0.2 * pos, null, value),
    group: end ? `band-${pos}` : null,
    groupLabel: `dm ${pos}`,
    end,
  });

  it('draws a sensor with its band as that line, red-rimmed above the threshold', () => {
    render(null, 'lines', [band(1, 20, [0.9, 0.2]), band(2, 150, [0.9, 0.4]), band(3, 5, null)]);
    const bands = container.querySelectorAll('[data-testid="zone-band"]');
    expect(bands).toHaveLength(2);
    expect([bands[0].getAttribute('x1'), bands[0].getAttribute('x2')]).toEqual(['0.1', '0.9']);
    // dm 2 over its threshold: a red line under the coloured one.
    expect(container.querySelectorAll('line[stroke="#dc2626"]')).toHaveLength(1);
    // dm 3 has no band in the plan: a dot.
    expect(container.querySelectorAll('[data-testid="zone-point"]')).toHaveLength(1);
  });

  it('shows the sensor when hovering its band', () => {
    render(null, 'lines', [band(7, 42, [0.9, 0.2])]);
    hover(container.querySelector('[data-testid="zone-band"]')!);
    expect(container.textContent).toContain('dm 7 (#7)');
    expect(container.textContent).toContain('42');
  });

  it('reports a click on a band, not a drag', () => {
    const clicked: number[] = [];
    act(() => {
      root.render(
        <LageplanZoneOverlay imageUrl={null} points={[band(5, 1, [0.9, 0.2])]} mode="lines" onPointClick={(pos) => clicked.push(pos)} />,
      );
    });
    const target = container.querySelector('[data-testid="zone-band"]')!;
    act(() => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(clicked).toEqual([5]);
  });
});

describe('alignedFraction', () => {
  it('places a point as the alignment wizard does', () => {
    // 1000x500 plan: the wizard draws it at 0.868 - 86.8 canvas px are a tenth of its width.
    const [x, y] = alignedFraction(
      [0.2, 0.3],
      { offset_x: 86.8, offset_y: 0, scale_x: 1, scale_y: 2, flip_y: true },
      [1000, 500],
    );
    expect(x).toBeCloseTo(0.3);
    expect(y).toBeCloseTo(1.4);
    // Without the image size (yet) no offsets.
    expect(alignedFraction([0.2, 0.3], { offset_x: 86.8 }, null)).toEqual([0.2, 0.3]);
    expect(alignedFraction([0.2, 0.3], null, [1000, 500])).toEqual([0.2, 0.3]);
  });
});

describe('convexHull', () => {
  it('drops the inner points of a grid', () => {
    const grid: Array<[number, number]> = [0, 1, 2].flatMap((x) => [0, 1, 2].map((y) => [x, y] as [number, number]));
    expect(convexHull(grid)).toEqual([[0, 0], [2, 0], [2, 2], [0, 2]]);
  });

  it('returns fewer than three points as they are', () => {
    expect(convexHull([[1, 1]])).toEqual([[1, 1]]);
    expect(convexHull([[3, 1], [1, 1]])).toEqual([[1, 1], [3, 1]]);
  });
});

describe('segmentPadding', () => {
  it('is half the typical sensor spacing, within bounds', () => {
    expect(segmentPadding([[0, 0], [100, 0], [200, 0]], 1000)).toBe(50);
    expect(segmentPadding([[0, 0], [1, 0]], 1000)).toBe(20);
    expect(segmentPadding([[0, 0]], 1000)).toBe(40);
  });
});

describe('LageplanZoneOverlay highlight', () => {
  it('rings the sensor pointed out from outside, and nothing without one', () => {
    act(() => {
      root.render(<LageplanZoneOverlay imageUrl={null} points={POINTS} height={300} mode="points" highlightedPosition={3} />);
    });
    const ring = container.querySelector('[data-testid="zone-highlight"]');
    expect(ring?.getAttribute('data-test-key')).toBe('3');
    expect(ring?.tagName).toBe('circle');

    act(() => {
      root.render(<LageplanZoneOverlay imageUrl={null} points={POINTS} height={300} mode="points" highlightedPosition={null} />);
    });
    expect(container.querySelector('[data-testid="zone-highlight"]')).toBeNull();
  });

  it('draws a highlighted dm band along its line', () => {
    const band = { ...point(4, 0.2, 0.5, null), end: [0.8, 0.5] as [number, number], group: 'band-4' };
    act(() => {
      root.render(<LageplanZoneOverlay imageUrl={null} points={[band]} height={300} mode="lines" highlightedPosition={4} />);
    });
    expect(container.querySelector('[data-testid="zone-highlight"]')?.tagName).toBe('line');
  });
});

describe('LageplanZoneOverlay - as the heatmap', () => {
  it('rings the selected sensor white, apart from the highlighted one', () => {
    act(() => {
      root.render(
        <LageplanZoneOverlay imageUrl={null} points={POINTS} mode="points" selectedPosition={1} highlightedPosition={3} />,
      );
    });
    const selected = container.querySelector('[data-testid="zone-selected"]');
    expect(selected?.getAttribute('data-test-key')).toBe('1');
    expect(selected?.getAttribute('class')).toBe('lageplan-zone-selected');
    expect(container.querySelector('[data-testid="zone-highlight"]')?.getAttribute('data-test-key')).toBe('3');
  });

  it('reports a click on a sensor of a segment, not on the segment itself', () => {
    const clicked: number[] = [];
    act(() => {
      root.render(
        <LageplanZoneOverlay imageUrl={null} points={POINTS} mode="segments" onPointClick={(pos) => clicked.push(pos)} />,
      );
    });
    const sensor = container.querySelector('[data-testid="zone-point"][data-test-key="2"]')!;
    act(() => {
      sensor.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      container.querySelector('[data-testid="zone-segment"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(clicked).toEqual([2]);
  });

  it('draws the computed suspicion points as lettered rings where the sensors would lie', () => {
    act(() => {
      root.render(
        <LageplanZoneOverlay
          imageUrl={null}
          points={POINTS}
          mode="segments"
          suspicions={[
            { id: 's1', x: 0.6, y: 0.25, lageplan: null, label: 'A', state: 'neu', strength: 1 },
            { id: 's2', x: 0.2, y: 0.25, lageplan: null, label: 'B', state: 'quittiert', strength: 0 },
            { id: 'off', x: Number.NaN, y: 0.5, lageplan: null, label: 'C', state: 'neu', strength: 0.5 },
          ]}
        />,
      );
    });
    const markers = [...container.querySelectorAll('[data-testid="suspicion-marker"]')];
    expect(markers.map((marker) => marker.getAttribute('data-test-key'))).toEqual(['s1', 's2']);
    expect(markers.map((marker) => marker.textContent)).toEqual(['A', 'B']);
    expect(markers[1].getAttribute('class')).toContain('lageplan-zone-suspicion--quittiert');
    // On sensor 2 (0.6, 0.25 of the stand-in square), the stronger one larger.
    const [strong, weak] = markers.map((marker) => marker.querySelector('circle')!);
    expect([strong.getAttribute('cx'), strong.getAttribute('cy')]).toEqual(['0.6', '0.25']);
    expect(Number(strong.getAttribute('r'))).toBeGreaterThan(Number(weak.getAttribute('r')));
  });

  it('marks the segments of an mx-va point instead of a ring, its letter in the strongest one', () => {
    act(() => {
      root.render(
        <LageplanZoneOverlay
          imageUrl={null}
          points={POINTS}
          mode="segments"
          suspicions={[
            {
              id: 's1', x: 0.6, y: 0.25, lageplan: null, label: 'A', state: 'neu', strength: 1,
              segments: [[[0.5, 0], [0.7, 0], [0.7, 0.5], [0.5, 0.5]], [[0.1, 0], [0.3, 0], [0.3, 0.5]]],
              badge: [0.6, 0.25],
            },
          ]}
        />,
      );
    });
    const [marker] = container.querySelectorAll('[data-testid="suspicion-marker"]');
    expect(marker.querySelectorAll('[data-testid="suspicion-segment"]')).toHaveLength(2);
    // Only the badge - no ring sized by strength.
    const circles = marker.querySelectorAll('circle');
    expect(circles).toHaveLength(1);
    expect(circles[0].getAttribute('class')).toBe('lageplan-zone-suspicion-badge');
    expect([circles[0].getAttribute('cx'), circles[0].getAttribute('cy')]).toEqual(['0.6', '0.25']);
    expect(marker.textContent).toBe('A');
  });
});
