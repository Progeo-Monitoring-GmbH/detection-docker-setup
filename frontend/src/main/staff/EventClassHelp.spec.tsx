// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import de from '../../locales/de';
import en from '../../locales/en';
import { EventClassGuide, EventClassHelpBody, EventClassTerm } from './EventClassHelp';
import { CLASS_EXAMPLES } from './eventClassExamples';
import { EVENT_CLASSES } from './measureEvents';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('CLASS_EXAMPLES', () => {
  it('has a picture-book example for every class, inside the plot', () => {
    for (const cls of EVENT_CLASSES) {
      const { series } = CLASS_EXAMPLES[cls];
      expect(series.some((each) => each.role === 'sensor')).toBe(true);
      for (const { values } of series) {
        expect(values.length).toBeGreaterThan(10);
        expect(values.every((value) => value >= -0.05 && value <= 1.05)).toBe(true);
      }
    }
  });

  it('tells the classes apart the way the rating guide does', () => {
    const sensor = (cls: keyof typeof CLASS_EXAMPLES) =>
      CLASS_EXAMPLES[cls].series.find((each) => each.role === 'sensor')!.values;
    const last = (values: number[]) => values[values.length - 1];
    // Step: a new level that stays; box: back down.
    expect(last(sensor('step')) - sensor('step')[0]).toBeGreaterThan(0.3);
    expect(Math.abs(last(sensor('box')) - sensor('box')[0])).toBeLessThan(0.1);
    // Spike: one single cell up.
    expect(sensor('spike').filter((value) => value > 0.6)).toHaveLength(1);
    // Leak: the neighbour rises less, the sensor further away not at all.
    const leak = CLASS_EXAMPLES.leak.series;
    const peak = (role: string) => Math.max(...leak.find((each) => each.role === role)!.values);
    expect(peak('sensor')).toBeGreaterThan(peak('neighbor'));
    expect(peak('neighbor')).toBeGreaterThan(peak('far') + 0.1);
  });

  it('has a definition in both languages for every class', () => {
    for (const cls of EVENT_CLASSES) {
      expect(de[`me_class_help_${cls}`]).toBeTruthy();
      expect(en[`me_class_help_${cls}`]).toBeTruthy();
    }
  });
});

describe('EventClassHelp', () => {
  it('shows a class with its definition and one line per series', () => {
    act(() => root.render(<EventClassHelpBody cls="leak" />));
    expect(container.textContent).toContain('me_class_leak');
    expect(container.textContent).toContain('me_class_help_leak');
    expect(container.querySelectorAll('polyline')).toHaveLength(CLASS_EXAMPLES.leak.series.length);
    // Several series: the key names them.
    expect(container.textContent).toContain('me_example_neighbor');
  });

  it('explains a class name on focus', async () => {
    act(() => root.render(<EventClassTerm cls="box">Kasten</EventClassTerm>));
    const term = container.querySelector<HTMLElement>('.me-class-term')!;
    // Shown after a short delay (no flicker while the pointer passes by).
    await act(async () => {
      term.focus();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const popover = document.querySelector('[data-testid="event-class-help"][data-test-key="box"]');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain('me_class_help_box');
  });

  it('opens the overview of every class with its example on a click', () => {
    act(() => root.render(<EventClassGuide />));
    expect(document.querySelector('[data-testid="event-class-guide-popover"]')).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="event-class-guide"]')!.click());
    const guide = document.querySelector('[data-testid="event-class-guide-popover"]')!;
    expect(guide.querySelectorAll('[data-testid="event-class-example"]')).toHaveLength(EVENT_CLASSES.length);
  });
});
