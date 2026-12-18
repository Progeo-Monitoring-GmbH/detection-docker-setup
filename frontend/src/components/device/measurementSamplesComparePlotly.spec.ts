import { describe, expect, it } from 'vitest';
import {
  compareLayout,
  compareShapes,
  highlightedTraces,
  sensorUid,
} from './measurementSamplesComparePlotly';

type Trace = { uid: string; xaxis?: string; line: { width: number }; opacity?: number };

// The sum plot (x) has two lines, the sensor plot (x2) three.
const traces: Trace[] = [
  { uid: 'pair-sum', line: { width: 2 } },
  { uid: 'pair-diff', line: { width: 2 } },
  { uid: sensorUid(0), xaxis: 'x2', line: { width: 2 } },
  { uid: sensorUid(3), xaxis: 'x2', line: { width: 2 } },
  { uid: sensorUid(7), xaxis: 'x2', line: { width: 2 } },
];

describe('highlightedTraces', () => {
  it('leaves the traces as they are without a match', () => {
    expect(highlightedTraces(traces, null)).toBe(traces);
    expect(highlightedTraces(traces, 'sensor-99')).toBe(traces);
    expect(highlightedTraces(traces, [])).toBe(traces);
  });

  it('widens the hovered line and fades the others of its plot only', () => {
    const result = highlightedTraces(traces, sensorUid(3));
    expect(result[3]).toEqual({ ...traces[3], line: { width: 4 } });
    expect(result[2].opacity).toBe(0.3);
    expect(result[4].opacity).toBe(0.3);
    expect(result[0]).toBe(traces[0]);
    expect(result[1]).toBe(traces[1]);
  });

  it('widens several lines (a measure event\'s sensors), unknown ones left out', () => {
    const result = highlightedTraces(traces, [sensorUid(0), sensorUid(7), sensorUid(12)]);
    expect(result[2].line.width).toBe(4);
    expect(result[4].line.width).toBe(4);
    expect(result[2].opacity).toBeUndefined();
    expect(result[3].opacity).toBe(0.3);
    expect(result[0]).toBe(traces[0]);
  });
});

describe('setting change lines', () => {
  const geometry = { height: 600, sensors: [0.55, 0.9] as [number, number], sum: [0, 0.4] as [number, number], toolbarTop: 0 };
  const lines = [{ key: '7', time: 1_700_000_000_000, label: 'Alarmschwelle: 100 → 180' }];

  it('draws a dash-dotted line across the third plot only', () => {
    const shapes = compareShapes({
      thresholdArea: { top: null, lines: [] },
      thresholdLineColors: '',
      period: null,
      geometry,
      offlineSpans: [],
      changeLines: lines,
      selectedRange: null,
      currentFrame: null,
    });

    expect(shapes).toEqual([
      expect.objectContaining({
        type: 'line',
        xref: 'x2',
        yref: 'paper',
        x0: lines[0].time,
        x1: lines[0].time,
        y0: 0,
        y1: 0.4,
        line: expect.objectContaining({ dash: 'dashdot' }),
      }),
    ]);
  });

  it('puts a marker with the change as hover text on top of each line', () => {
    const layout = compareLayout({
      margin: { l: 0, r: 0, t: 0, b: 0 },
      uiRevision: 'x',
      shapes: [],
      geometry,
      noSensors: false,
      changeLines: lines,
      sumMode: 'sum',
      showSumDiff: false,
      history: false,
      t: (key: string) => key,
      axisTitle: (text: string) => text,
    });

    expect(layout.annotations).toEqual([
      expect.objectContaining({ xref: 'x2', x: lines[0].time, y: 0.4, hovertext: 'Alarmschwelle: 100 → 180' }),
    ]);
  });
});
