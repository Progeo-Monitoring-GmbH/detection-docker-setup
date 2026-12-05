import { describe, expect, it } from 'vitest';
import { highlightedTraces, sensorUid } from './measurementSamplesComparePlotly';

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
