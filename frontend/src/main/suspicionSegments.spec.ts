import { describe, expect, it } from 'vitest';
import { placeSuspicionMarkers } from '../components/device/SuspicionMarkers';
import {
  segmentCentre,
  segmentNamesOf,
  suspicionMarkersOf,
  type ComputedSuspicionPoint,
  type SuspicionSegment,
} from './computedSuspicion';

// smartex® mx-va / mx-al compute no leak position: the segments over the
// threshold are marked, the letter in the middle of the strongest one.

const point = (
  id: string,
  overrides: Partial<ComputedSuspicionPoint> = {},
): ComputedSuspicionPoint => ({
  id,
  x: 0.2,
  y: 0.3,
  lageplan: 5,
  strength: 1,
  sensor_ids: [4, 5],
  state: 'neu',
  active: true,
  severity: 'kritisch',
  max_value: 900,
  max_exceedance: 10,
  first_seen: null,
  last_seen: null,
  readings: 3,
  alarm_ids: [],
  pending_ack_alarm_ids: [],
  x_m: null,
  y_m: null,
  alarms: [],
  ...overrides,
});

const field = (
  name: string | null,
  points: Array<[number, number]>,
  sensorIds: number[],
): SuspicionSegment => ({
  id: name ?? 'unnamed',
  name,
  lageplan: 5,
  points,
  sensor_ids: sensorIds,
});

const MX04 = field('mx 04', [[0.4, 0.1], [0.6, 0.1], [0.6, 0.3], [0.4, 0.3]], [4]);
const MX05 = field('mx 05', [[0.6, 0.1], [0.8, 0.1], [0.8, 0.3], [0.6, 0.3]], [5]);

describe('segmentCentre', () => {
  it('is the middle of a field', () => {
    const [x, y] = segmentCentre(MX04.points) as [number, number];
    expect(x).toBeCloseTo(0.5);
    expect(y).toBeCloseTo(0.2);
  });

  it('is the area centroid of an L-shaped field, not the corners mean', () => {
    const shape: Array<[number, number]> = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
    const [x, y] = segmentCentre(shape) as [number, number];
    expect(x).toBeCloseTo(5 / 6);
    expect(y).toBeCloseTo(5 / 6);
  });

  it('falls back to the corners mean without an area, and to null without corners', () => {
    expect(segmentCentre([[0, 0], [1, 1], [2, 2]])).toEqual([1, 1]);
    expect(segmentCentre([])).toBeNull();
  });
});

describe('segmentNamesOf', () => {
  it('names the segments, an unnamed one by its sensors', () => {
    const named = segmentNamesOf(
      point('p', { segments: [MX05, field(null, MX04.points, [4])] }),
      (id) => `Sensor ${id}`,
    );
    expect(named).toBe('mx 05, Sensor 4');
  });

  it('is null without segments - the point keeps its sensors label', () => {
    expect(segmentNamesOf(point('p'), String)).toBeNull();
    expect(segmentNamesOf(point('p', { segments: [] }), String)).toBeNull();
  });
});

describe('suspicionMarkersOf - segments', () => {
  it('marks the segments, the letter in the middle of the strongest one', () => {
    const [marker] = suspicionMarkersOf([point('p', { segments: [MX05, MX04] })]);

    expect(marker.label).toBe('A');
    expect(marker.segments).toEqual([MX05.points, MX04.points]);
    expect(marker.badge?.[0]).toBeCloseTo(0.7);
    expect(marker.badge?.[1]).toBeCloseTo(0.2);
  });

  it('keeps the ring of a point without segments (other products)', () => {
    const [marker] = suspicionMarkersOf([point('p')]);

    expect(marker.segments).toBeUndefined();
    expect(marker.badge).toBeUndefined();
  });

  it('ignores a segment without an outline', () => {
    const [marker] = suspicionMarkersOf([
      point('p', { segments: [field('mx 09', [[0.1, 0.1]], [9])] }),
    ]);

    expect(marker.segments).toBeUndefined();
  });
});

describe('placeSuspicionMarkers - segments', () => {
  it('places the outlines and the letter in plan image pixels, as the heat limitations', () => {
    const [marker] = suspicionMarkersOf([point('p', { segments: [MX04] })]);
    const [placed] = placeSuspicionMarkers([marker], null, null, false, {
      width: 1000,
      height: 500,
    });

    expect(placed.wx).toBeCloseTo(500);
    expect(placed.wy).toBeCloseTo(100);
    expect(placed.segmentsWorld?.[0][2][0]).toBeCloseTo(600);
    expect(placed.segmentsWorld?.[0][2][1]).toBeCloseTo(150);
  });
});
