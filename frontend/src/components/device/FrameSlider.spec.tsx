// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FrameSlider, {
  alarmLanes,
  alarmPosition,
  ANIMATION_FRAME_MS,
  type AlarmSpan,
  type EventSpan,
  draggedSelection,
  focusFrameIndex,
  frameAt,
} from './FrameSlider';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TIMESTAMPS = [0, 3600, 7200, 10800, 14400].map((seconds) => 1_790_000_000 + seconds);

let container: HTMLDivElement;
let root: Root;
let shown: number[];

const Harness = ({ start, alarms }: { start: number; alarms?: AlarmSpan[] }) => {
  const [index, setIndex] = useState(start);
  shown.push(index);
  return <FrameSlider id="frames" timestamps={TIMESTAMPS} index={index} onChange={setIndex} alarms={alarms} />;
};

const render = (start = 0, alarms?: AlarmSpan[]) => {
  act(() => root.render(<Harness start={start} alarms={alarms} />));
};

const current = () => Number(container.querySelector<HTMLInputElement>('#frames')!.value);
const button = () => container.querySelector('button')!;
const tick = (frames = 1) => act(() => vi.advanceTimersByTime(frames * ANIMATION_FRAME_MS));
const space = (target: EventTarget = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  shown = [];
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // The hidden measure events are remembered there (useHiddenEvents).
  localStorage.clear();
});

describe('FrameSlider animation', () => {
  it('steps through the frames and stops at the last one', () => {
    render(1);
    act(() => button().click());
    expect(button().getAttribute('aria-pressed')).toBe('true');
    tick();
    expect(current()).toBe(2);
    tick(5);
    expect(current()).toBe(4);
    expect(button().getAttribute('aria-pressed')).toBe('false');
  });

  it('starts from the first frame when it is at the end', () => {
    render(4);
    act(() => button().click());
    expect(current()).toBe(0);
    tick(2);
    expect(current()).toBe(2);
  });

  it('stops where it is when pressed again', () => {
    render(0);
    act(() => button().click());
    tick(2);
    act(() => button().click());
    tick(3);
    expect(current()).toBe(2);
  });

  it('starts and stops with the space bar', () => {
    render(0);
    space();
    tick();
    expect(current()).toBe(1);
    space();
    tick(3);
    expect(current()).toBe(1);
  });

  it('a hidden slider (a preloaded tab) leaves the space bar alone', () => {
    container.hidden = true;
    render(0);
    space();
    tick(2);
    expect(current()).toBe(0);
    container.hidden = false;
  });

  it('leaves the space bar to text fields', () => {
    render(0);
    const field = document.createElement('input');
    document.body.appendChild(field);
    space(field);
    tick(2);
    expect(current()).toBe(0);
    field.remove();
  });
});

const at = (frame: number) => TIMESTAMPS[0] * 1000 + frame * 3600 * 1000;
const alarm = (from: number, to: number): AlarmSpan => ({ key: `a${from}`, from: at(from), to: at(to), label: 'Alarm' });

describe('FrameSlider alarms', () => {
  it('places an alarm over its frames, cut to the slider', () => {
    expect(alarmPosition(TIMESTAMPS, alarm(1, 3))).toEqual({ left: 0.25, right: 0.75 });
    expect(alarmPosition(TIMESTAMPS, alarm(-5, 2))).toEqual({ left: 0, right: 0.5 });
    expect(alarmPosition(TIMESTAMPS, alarm(3, 99))).toEqual({ left: 0.75, right: 1 });
    expect(alarmPosition(TIMESTAMPS, alarm(10, 12))).toBeNull();
  });

  it('finds the frame an alarm starts in', () => {
    expect(frameAt(TIMESTAMPS, at(1.5))).toBe(1); // the 1 h frame from 1:00 holds 1:30
    expect(frameAt(TIMESTAMPS, at(2))).toBe(2);
    expect(frameAt(TIMESTAMPS, at(-1))).toBe(0);
    expect(frameAt(TIMESTAMPS, at(9))).toBe(4);
  });

  it('takes the next frame after a gap without data', () => {
    const gappy = [0, 1, 2, 10, 11].map((hour) => TIMESTAMPS[0] + hour * 3600);
    expect(frameAt(gappy, at(5))).toBe(3); // 5:00 lies in the gap: on to 10:00
    expect(frameAt(gappy, at(2.5))).toBe(2);
  });

  it('gives each Verdachtsstelle a lane of its own and jumps to one on click', () => {
    render(0, [alarm(2, 3), alarm(1, 4), alarm(10, 11)]);
    const lanes = [...container.querySelectorAll<HTMLButtonElement>('.frame-slider__lane')];
    // Outside of the frames: left out.
    expect(lanes.map((lane) => lane.dataset.testKey)).toEqual(['a2', 'a1']);
    // By their start: a1 on top, a2 below - overlapping, yet both visible.
    expect(lanes.map((lane) => lane.style.getPropertyValue('--lane'))).toEqual(['1', '0']);
    expect(container.querySelector<HTMLElement>('.frame-slider__lanes')!.style.getPropertyValue('--lane-count')).toBe('2');
    act(() => lanes[0].click());
    expect(current()).toBe(2);
  });

  it('lays the lanes below the track - nothing over it', () => {
    render(0, [alarm(2, 3)]);
    const lanes = container.querySelector('.frame-slider__lanes')!;
    const input = container.querySelector('input[type="range"]')!;
    expect(input.compareDocumentPosition(lanes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('.frame-slider__alarm-layer')).toBeNull();
  });

  it('colours a lane by its state and explains the colours in a legend', () => {
    render(0, [alarm(1, 2), { ...alarm(2, 3), state: 'geloest' }]);
    const lanes = [...container.querySelectorAll('.frame-slider__lane')];
    expect(lanes[0].className).toContain('frame-slider__lane--neu');
    expect(lanes[1].className).toContain('frame-slider__lane--geloest');
    const legend = container.querySelector('[data-testid="frame-slider-lane-legend"]')!;
    // Only the states that occur.
    expect(legend.querySelectorAll('.frame-slider__lane-swatch')).toHaveLength(2);
    expect(legend.querySelector('.frame-slider__lane-swatch--quittiert')).toBeNull();
  });

  it('tells a hovered or focused lane in the app\'s tooltip card and reports it', () => {
    const onAlarmHover = vi.fn();
    act(() =>
      root.render(
        <FrameSlider
          id="frames"
          timestamps={TIMESTAMPS}
          index={0}
          onChange={() => {}}
          alarms={[{ ...alarm(2, 3), label: 'Verdachtsstelle A', details: [{ label: 'Sensors', value: '12, 13' }] }]}
          onAlarmHover={onAlarmHover}
        />,
      ),
    );
    const lane = container.querySelector<HTMLButtonElement>('.frame-slider__lane')!;
    act(() => lane.focus());
    const tooltip = container.querySelector('[data-testid="frame-slider-alarm-tooltip"]')!;
    expect(tooltip.className).toContain('alarm-tooltip');
    expect(tooltip.querySelector('.alarm-tooltip-title')!.textContent).toBe('Verdachtsstelle A');
    expect(tooltip.textContent).toContain('12, 13');
    expect(tooltip.textContent).toContain('1 hour');
    expect(onAlarmHover).toHaveBeenLastCalledWith('a2');
    expect(lane.className).toContain('is-highlighted');
    act(() => lane.blur());
    expect(container.querySelector('[data-testid="frame-slider-alarm-tooltip"]')).toBeNull();
    expect(onAlarmHover).toHaveBeenLastCalledWith(null);
  });

  it('highlights the lane pointed out elsewhere and dims the others', () => {
    act(() =>
      root.render(
        <FrameSlider
          id="frames"
          timestamps={TIMESTAMPS}
          index={0}
          onChange={() => {}}
          alarms={[alarm(1, 2), alarm(2, 3)]}
          highlightedAlarm="a2"
        />,
      ),
    );
    const [first, second] = container.querySelectorAll('.frame-slider__lane');
    expect(second.className).toContain('is-highlighted');
    expect(first.className).toContain('is-dimmed');
    // No tooltip for a lane pointed out elsewhere - only for one hovered here.
    expect(container.querySelector('[data-testid="frame-slider-alarm-tooltip"]')).toBeNull();
  });

  it('gives up to twelve their own lanes, packs more', () => {
    const spans = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, left: i / 20, right: i / 20 + 0.01 }));
    expect(alarmLanes(spans(12)).count).toBe(12);
    // More: one that ended takes the next - these never overlap.
    expect(alarmLanes(spans(13)).count).toBe(1);
    const overlapping = Array.from({ length: 13 }, (_, i) => ({ key: `k${i}`, left: 0, right: 1 }));
    expect(alarmLanes(overlapping).count).toBe(13);
  });
});

describe('FrameSlider visible range', () => {
  const renderRange = (visibleRange: { from: number; to: number } | null) =>
    act(() =>
      root.render(
        <FrameSlider id="frames" timestamps={TIMESTAMPS} index={0} onChange={() => {}} visibleRange={visibleRange} />,
      ),
    );
  const band = () => container.querySelector<HTMLElement>('.frame-slider__visible');

  it('marks the shown span on the track, cut to the frames', () => {
    renderRange({ from: at(1), to: at(3) });
    expect(band()!.style.left).toBe('25%');
    expect(band()!.style.width).toBe('50%');

    renderRange({ from: at(-2), to: at(99) });
    expect(band()!.style.left).toBe('0%');
    expect(band()!.style.width).toBe('100%');
  });

  it('has no band without a span or outside of the frames', () => {
    renderRange(null);
    expect(band()).toBeNull();
    renderRange({ from: at(10), to: at(12) });
    expect(band()).toBeNull();
  });
});

describe('FrameSlider selection', () => {
  // jsdom has no layout: the strip counts as 400 px wide from x 0 - over the
  // 5 frames one frame is 100 px (25 %).
  const strip = () => container.querySelector<HTMLElement>('[data-testid="frame-slider-selection-strip"]')!;
  const band = () => container.querySelector<HTMLElement>('[data-testid="frame-slider-selection"]');
  const fire = (target: Element, type: string, x: number) =>
    act(() => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400 } as DOMRect);
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x }));
    });
  const drag = (target: Element, from: number, to: number) => {
    fire(target, 'pointerdown', from);
    fire(strip(), 'pointermove', to);
    fire(strip(), 'pointerup', to);
  };
  let picked: { from: number; to: number }[];
  const renderSelection = (selection: { from: number; to: number } | null) =>
    act(() =>
      root.render(
        <FrameSlider
          id="frames"
          timestamps={TIMESTAMPS}
          index={0}
          onChange={() => {}}
          selection={selection}
          onSelectionChange={(next) => picked.push(next)}
        />,
      ),
    );

  beforeEach(() => {
    picked = [];
  });

  it('moves a band whole and keeps it inside, resizes one edge down to a frame', () => {
    expect(draggedSelection({ mode: 'move', left: 0.25, right: 0.5 }, 0.25, 0.25)).toEqual({ left: 0.5, right: 0.75 });
    expect(draggedSelection({ mode: 'move', left: 0.25, right: 0.5 }, 0.9, 0.25)).toEqual({ left: 0.75, right: 1 });
    expect(draggedSelection({ mode: 'start', left: 0.25, right: 0.5 }, 0.5, 0.25)).toEqual({ left: 0.25, right: 0.5 });
    expect(draggedSelection({ mode: 'end', left: 0.25, right: 0.5 }, 0.25, 0.25)).toEqual({ left: 0.25, right: 0.75 });
    expect(draggedSelection({ mode: 'create', left: 0.5, right: 0.5 }, -0.25, 0.25)).toEqual({ left: 0.25, right: 0.5 });
  });

  it('shows the selection as a band below the track', () => {
    renderSelection({ from: at(1), to: at(2) });
    expect(band()!.style.left).toBe('25%');
    expect(band()!.style.width).toBe('25%');
    expect(container.querySelector('.frame-slider__selection-shade')).not.toBeNull();
  });

  it('drags the band to another time, keeping its length', () => {
    renderSelection({ from: at(1), to: at(2) });
    drag(band()!, 150, 250);
    expect(picked).toEqual([{ from: at(2), to: at(3) }]);
  });

  it('changes the length at a grip', () => {
    renderSelection({ from: at(1), to: at(2) });
    drag(container.querySelector('[data-testid="frame-slider-selection-end"]')!, 200, 400);
    expect(picked).toEqual([{ from: at(1), to: at(4) }]);
  });

  it('draws a new selection on the empty strip - a click alone draws none', () => {
    renderSelection(null);
    expect(band()).toBeNull();
    drag(strip(), 300, 100);
    expect(picked).toEqual([{ from: at(1), to: at(3) }]);
    drag(strip(), 200, 200);
    expect(picked).toHaveLength(1);
  });

  it('moves the focused band a frame with the arrow keys', () => {
    renderSelection({ from: at(1), to: at(2) });
    act(() => {
      band()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(picked).toEqual([{ from: at(2), to: at(3) }]);
  });

  it('has no strip without onSelectionChange', () => {
    act(() => root.render(<FrameSlider id="frames" timestamps={TIMESTAMPS} index={0} onChange={() => {}} />));
    expect(container.querySelector('[data-testid="frame-slider-selection-strip"]')).toBeNull();
  });
});

describe('focusFrameIndex', () => {
  const timestamps = [1000, 2000, 3000, 4000];

  it('gives the frame holding the time', () => {
    expect(focusFrameIndex(timestamps, 2500 * 1000)).toBe(1);
    expect(focusFrameIndex(timestamps, 1000 * 1000)).toBe(0);
  });

  it('gives the newest frame for a time after it', () => {
    expect(focusFrameIndex(timestamps, 9000 * 1000)).toBe(3);
  });

  it('gives null without a time, without frames or before the first frame', () => {
    expect(focusFrameIndex(timestamps, null)).toBeNull();
    expect(focusFrameIndex(timestamps, Number.NaN)).toBeNull();
    expect(focusFrameIndex([], 2000 * 1000)).toBeNull();
    expect(focusFrameIndex(timestamps, 500 * 1000)).toBeNull();
  });
});

describe('FrameSlider offline spans', () => {
  it('shades a span without data gray behind the track and names it', () => {
    const first = TIMESTAMPS[0] * 1000;
    act(() =>
      root.render(
        <FrameSlider
          id="frames"
          timestamps={TIMESTAMPS}
          index={0}
          onChange={() => {}}
          offlineSpans={[
            // Hours 1 to 3 of the four: the middle half.
            { from: first + 3_600_000, to: first + 3 * 3_600_000 },
            // Before the frames: not shown.
            { from: first - 9e7, to: first - 8e7 },
          ]}
          offlineLabel="Offline for over 24 h"
        />,
      ),
    );

    const spans = container.querySelectorAll<HTMLElement>('[data-testid="frame-slider-offline"]');
    expect(spans).toHaveLength(1);
    expect(spans[0].style.left).toBe('25%');
    expect(spans[0].style.width).toContain('50%');
    expect(container.querySelector('[data-testid="frame-slider-offline-legend"]')?.textContent).toBe(
      'Offline for over 24 h',
    );
  });

  it('shows no legend without a span on the slider', () => {
    act(() => root.render(<FrameSlider id="frames" timestamps={TIMESTAMPS} index={0} onChange={() => {}} offlineLabel="x" />));
    expect(container.querySelector('[data-testid="frame-slider-offline-legend"]')).toBeNull();
  });
});

describe('FrameSlider measure events', () => {
  const KINDS = [
    { key: 'leak', label: 'Leak', color: 'rgb(1, 2, 3)' },
    { key: 'box', label: 'Box', color: 'rgb(4, 5, 6)' },
    { key: 'spike', label: 'Spike', color: 'rgb(7, 8, 9)' },
  ];
  const event = (from: number, to: number, kind = 'leak', openId: number | null = 41): EventSpan => ({
    key: `e${from}`,
    from: at(from),
    to: at(to),
    label: `Event ${from}`,
    kind,
    openId,
    details: [{ label: 'Sensors', value: '3, 4' }],
  });
  const renderEvents = (
    spans: EventSpan[],
    onChange: (index: number) => void = () => {},
    onOpen?: (openId: number) => void,
  ) =>
    act(() =>
      root.render(
        <FrameSlider
          id="frames"
          timestamps={TIMESTAMPS}
          index={0}
          onChange={onChange}
          alarms={[alarm(1, 2)]}
          events={{ title: 'Measure events', kinds: KINDS, spans, onOpen }}
        />,
      ),
    );
  const eventLanes = () => [...container.querySelectorAll<HTMLButtonElement>('[data-testid="frame-slider-event"]')];

  it('gives the events lanes of their own below the Verdachtsstellen, coloured by class', () => {
    renderEvents([event(2, 3), event(1, 4, 'box'), event(10, 11)]);
    const group = container.querySelector('[data-testid="frame-slider-events"]')!;
    const alarms = container.querySelector('[data-testid="frame-slider-lanes"]')!;
    expect(alarms.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Outside of the frames: left out.
    expect(eventLanes().map((lane) => lane.dataset.testKey)).toEqual(['e2', 'e1']);
    expect(eventLanes().map((lane) => lane.style.getPropertyValue('--lane-color'))).toEqual(['rgb(1, 2, 3)', 'rgb(4, 5, 6)']);
    // The legend: only the classes that occur, in the kinds' order.
    const legend = container.querySelector('[data-testid="frame-slider-event-legend"]')!;
    expect(legend.textContent).toBe('Measure eventsLeakBox');
  });

  it('jumps to an event on click, opens it (onOpen, no new tab) on Ctrl/⌘ + click', () => {
    const onChange = vi.fn();
    const onOpen = vi.fn();
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderEvents([event(2, 3)], onChange, onOpen);
    act(() => eventLanes()[0].click());
    expect(onChange).toHaveBeenLastCalledWith(2);
    act(() => {
      eventLanes()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    });
    expect(onOpen).toHaveBeenCalledWith(41);
    expect(open).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('jumps on Ctrl/⌘ + click when the event is not openable', () => {
    const onChange = vi.fn();
    const onOpen = vi.fn();
    renderEvents([event(2, 3, 'leak', null)], onChange, onOpen);
    act(() => {
      eventLanes()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    });
    expect(onOpen).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(2);
  });

  it('tells a hovered event in the tooltip card', () => {
    renderEvents([event(2, 3, 'leak', null)]);
    act(() => eventLanes()[0].focus());
    const tooltip = container.querySelector('[data-testid="frame-slider-event-tooltip"]')!;
    expect(tooltip.querySelector('.alarm-tooltip-title')!.textContent).toBe('Event 2');
    expect(tooltip.textContent).toContain('3, 4');
    expect(tooltip.textContent).toContain('1 hour');
    act(() => eventLanes()[0].blur());
    expect(container.querySelector('[data-testid="frame-slider-event-tooltip"]')).toBeNull();
  });

  it('shows the tooltip above - below the slider when it sits in a sticky container', () => {
    renderEvents([event(2, 3)]);
    act(() => eventLanes()[0].focus());
    const tooltip = () => container.querySelector('[data-testid="frame-slider-event-tooltip"]')!;
    expect(tooltip().classList.contains('frame-slider__lane-tooltip--below')).toBe(false);
    act(() => eventLanes()[0].blur());

    // A sticky header (the Analyse page): above it nothing can be seen.
    container.style.position = 'sticky';
    act(() => eventLanes()[0].focus());
    expect(tooltip().classList.contains('frame-slider__lane-tooltip--below')).toBe(true);
    container.style.position = '';
  });

  it('reports the hovered event with its sensors - and null when it is left', () => {
    const onHover = vi.fn();
    const spans = [{ ...event(2, 3), sensors: [3, 4] }];
    act(() =>
      root.render(
        <FrameSlider
          id="frames"
          timestamps={TIMESTAMPS}
          index={0}
          onChange={() => {}}
          events={{ title: 'Measure events', kinds: KINDS, spans, onHover }}
        />,
      ),
    );
    act(() => eventLanes()[0].focus());
    expect(onHover).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'e2', sensors: [3, 4] }));
    act(() => eventLanes()[0].blur());
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it('hides a class from its legend entry and shows it again - the entry stays', () => {
    renderEvents([event(2, 3), event(1, 4, 'box')]);
    const toggle = (kind: string) =>
      container.querySelector<HTMLButtonElement>(`[data-testid="frame-slider-event-kind-toggle"][data-test-key="${kind}"]`)!;
    act(() => toggle('leak').click());
    expect(eventLanes().map((lane) => lane.dataset.testKey)).toEqual(['e1']);
    expect(toggle('leak').getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[data-testid="frame-slider-event-legend"]')!.textContent).toBe('Measure eventsLeakBox');
    act(() => toggle('leak').click());
    expect(eventLanes().map((lane) => lane.dataset.testKey)).toEqual(['e2', 'e1']);
  });

  it('hides all events from the legend title, and remembers it in this browser', () => {
    renderEvents([event(2, 3), event(1, 4, 'box')]);
    const all = () => container.querySelector<HTMLButtonElement>('[data-testid="frame-slider-events-toggle"]')!;
    act(() => all().click());
    expect(container.querySelector('[data-testid="frame-slider-events"]')).toBeNull();
    expect(all().getAttribute('aria-pressed')).toBe('false');
    // A new slider (another page, a reload) starts with them hidden.
    act(() => root.unmount());
    root = createRoot(container);
    renderEvents([event(2, 3), event(1, 4, 'box')]);
    expect(eventLanes()).toHaveLength(0);
    // Showing one class while all are hidden: that one (and the others not hidden one by one).
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="frame-slider-event-kind-toggle"][data-test-key="box"]')!.click(),
    );
    expect(eventLanes().map((lane) => lane.dataset.testKey)).toEqual(['e2', 'e1']);
  });

  it('has no event lanes or legend without events', () => {
    renderEvents([]);
    expect(container.querySelector('[data-testid="frame-slider-events"]')).toBeNull();
    expect(container.querySelector('[data-testid="frame-slider-event-legend"]')).toBeNull();
  });
});
