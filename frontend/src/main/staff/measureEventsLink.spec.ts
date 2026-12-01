import { describe, expect, it } from 'vitest';
import { funnelShape } from './MeasureEventKpis';
import { minimapView, scaleBarMeters } from './MeasureEventMinimap';
import { escapeHtml, sensorLines, sensorTitle } from './measureEvents';

describe('sensorTitle', () => {
  it('adds the measure point name, once', () => {
    expect(sensorTitle('S3', '149-7')).toBe('S3 · 149-7');
    expect(sensorTitle('S3', ' 149-7 ')).toBe('S3 · 149-7');
    expect(sensorTitle('S3', null)).toBe('S3');
    expect(sensorTitle('S3', '  ')).toBe('S3');
    expect(sensorTitle('S3', 'S3')).toBe('S3');
  });
});

describe('escapeHtml', () => {
  it('keeps a name from becoming markup in the chart labels', () => {
    expect(escapeHtml('<b>A&B</b>')).toBe('&lt;b&gt;A&amp;B&lt;/b&gt;');
  });
});

describe('sensorLines', () => {
  it('lists each measuring line once, sorted', () => {
    expect(sensorLines([{ line: 150 }, { line: 149 }, { line: null }, {}, { line: 150 }])).toEqual([
      149, 150,
    ]);
    expect(sensorLines([{ line: null }])).toEqual([]);
  });
});

describe('funnelShape', () => {
  it('reads the shape on the plan from the funnel features', () => {
    expect(funnelShape({ funnel_score: 0.8, funnel_ring1: 0.4, funnel_outer: 0.0 })).toBe('funnel');
    expect(funnelShape({ funnel_score: 0.01, funnel_ring1: 0.02, funnel_outer: 0.0 })).toBe('point');
    expect(funnelShape({ funnel_score: 0.01, funnel_ring1: 0.9, funnel_outer: 0.7 })).toBe('area');
    expect(funnelShape({ funnel_score: 0.3, funnel_ring1: 0.3, funnel_outer: 0.1 })).toBe('unclear');
    // Before rules-7, or no positions on the plan: not judgeable.
    expect(funnelShape({})).toBeNull();
    expect(funnelShape({ funnel_score: null })).toBeNull();
  });
});

const point = (x: number, y: number, x_end: number | null = null, y_end: number | null = null) => ({
  sensor_order: 1,
  x,
  y,
  x_end,
  y_end,
});

describe('minimapView', () => {
  it('frames every point and band end with some room, the same scale both ways', () => {
    const view = minimapView([point(0, 0), point(100, 50, 200, 50)]);
    expect(view.span).toBe(200);
    expect(view.x).toBeCloseTo(-12);
    expect(view.width).toBeCloseTo(224);
    expect(view.y).toBeCloseTo(-12);
    expect(view.height).toBeCloseTo(74);
  });

  it('a single point: a square around it', () => {
    const view = minimapView([point(5, 5)]);
    expect(view.width).toBeCloseTo(view.height);
    expect(view.x + view.width / 2).toBeCloseTo(5);
    expect(view.y + view.height / 2).toBeCloseTo(5);
  });
});

describe('scaleBarMeters', () => {
  it('a round length of about a quarter of the width', () => {
    expect(scaleBarMeters(21)).toBe(5);
    expect(scaleBarMeters(9)).toBe(2);
    expect(scaleBarMeters(400)).toBe(100);
    expect(scaleBarMeters(0.3)).toBeCloseTo(0.05);
    expect(scaleBarMeters(0)).toBeNull();
  });
});
