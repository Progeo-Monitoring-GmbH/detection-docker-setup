// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventLanes } from '../components/device/FrameSlider';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The modal and the class help load data and charts - not needed here.
vi.mock('./staff/MeasureEventModal', () => ({ default: () => null }));
vi.mock('./staff/EventClassHelp', () => ({ EventClassHelpBody: () => null }));

const { useAnalyseEventModal } = await import('./useAnalyseEventModal');

const lanesOf = (sensors: number[]): EventLanes => ({
  title: 'Measure events',
  kinds: [{ key: 'leak', label: 'Leak', color: 'red' }],
  spans: [{ key: 'event-7', from: 0, to: 1, label: 'Leak', kind: 'leak', sensors }],
});

// The hook's latest answer - kept after each render.
const latest: { current: ReturnType<typeof useAnalyseEventModal> | null } = { current: null };
const Harness = ({ lanes }: { lanes: EventLanes | null }) => {
  const answer = useAnalyseEventModal(lanes);
  useEffect(() => {
    latest.current = answer;
  });
  return null;
};
const result = () => latest.current!;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

describe('useAnalyseEventModal', () => {
  it('holds the sensors of the hovered event - until it is left or the lanes change', () => {
    const lanes = lanesOf([3, 4]);
    act(() => root.render(<Harness lanes={lanes} />));
    expect(result().hoveredSensors).toBeNull();

    act(() => result().events!.onHover!(lanes.spans[0]));
    expect(result().hoveredSensors).toEqual([3, 4]);

    act(() => result().events!.onHover!(null));
    expect(result().hoveredSensors).toBeNull();

    // Another period's lanes: the old event's sensors are no longer pointed out.
    act(() => result().events!.onHover!(lanes.spans[0]));
    act(() => root.render(<Harness lanes={lanesOf([3, 4])} />));
    expect(result().hoveredSensors).toBeNull();
  });
});
