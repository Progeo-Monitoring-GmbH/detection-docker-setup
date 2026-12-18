// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HeatmapV2Tracks from './HeatmapV2Tracks';
import { mapTracks, trackPaths, type PeakHistory, type StoredPeak, type TrackSummary } from './heatmapV2PeakHistory';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 0, 5, 6);

const peak = (track: number, x: number, y: number, extra: Partial<StoredPeak> = {}): StoredPeak => ({
  track,
  rank: 1,
  x_m: x,
  y_m: y,
  value: 10,
  z: 2,
  edge: false,
  sensor: 4,
  sensor_name: 'L-4',
  event: null,
  ...extra,
});

const summary = (track: number, extra: Partial<TrackSummary> = {}): TrackSummary => ({
  track,
  first: T0,
  last: T0 + 12 * HOUR,
  count: 3,
  x_m: 1,
  y_m: 1,
  max_z: 2,
  max_value: 10,
  best_rank: 1,
  sensor: 4,
  sensor_name: 'L-4',
  edge_share: 0,
  streak: 0,
  events: [],
  conspicuous: false,
  ...extra,
});

/** Track 1 (the leak) moves a little over three snapshots, track 2 shows up once, track 3 twice. */
const HISTORY: PeakHistory = {
  location_id: 7,
  lageplan_id: 3,
  from: T0 - 24 * HOUR,
  to: T0 + 24 * HOUR,
  config: { method: 'cubic', quantity: 'diff', ratio: false, count: 30, lam: 0.001 },
  config_hash: 'abc',
  algo_version: 2,
  block_hours: 6,
  z_min: 4,
  streak_min: 4,
  unit: 'mV',
  spacing: 4,
  other_config: 0,
  snapshots: [
    { at: T0, since: T0 - HOUR, runs: 30, peaks: [peak(1, 10, 20, { z: 5 }), peak(3, 2, 2)] },
    { at: T0 + 6 * HOUR, since: T0, runs: 30, peaks: [peak(1, 11, 20, { z: 6, event: 81 }), peak(2, 5, 5), peak(3, 2, 3)] },
    { at: T0 + 12 * HOUR, since: T0, runs: 30, peaks: [peak(1, 11, 21, { z: 6, event: 81 })] },
  ],
  tracks: [
    summary(1, { conspicuous: true, events: [81], max_z: 6, streak: 4 }),
    summary(3, { count: 2, sensor: 1, sensor_name: 'L-1' }),
    summary(2, { count: 1, sensor: 2, sensor_name: 'L-2' }),
  ],
};

describe('trackPaths / mapTracks', () => {
  it('follows every track through the snapshots in time order', () => {
    const paths = trackPaths(HISTORY);
    expect(paths.get(1)).toEqual([
      { x: 10, y: 20, at: T0 },
      { x: 11, y: 20, at: T0 + 6 * HOUR },
      { x: 11, y: 21, at: T0 + 12 * HOUR },
    ]);
    expect(paths.get(2)).toHaveLength(1);
  });

  it('draws the conspicuous tracks, or all seen twice - the picked one always', () => {
    expect(mapTracks(HISTORY, 'conspicuous', null).map((t) => t.track)).toEqual([1]);
    expect(mapTracks(HISTORY, 'all', null).map((t) => t.track)).toEqual([1, 3]);
    const picked = mapTracks(HISTORY, 'conspicuous', 2);
    expect(picked.map((t) => [t.track, t.selected])).toEqual([
      [1, false],
      [2, true],
    ]);
  });
});

let root: Root | null = null;
let host: HTMLElement | null = null;

const show = async (history: PeakHistory | null, onSelect = vi.fn()) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <HeatmapV2Tracks
          history={history}
          loading={false}
          failed={false}
          filter="conspicuous"
          onFilter={vi.fn()}
          selected={null}
          onSelect={onSelect}
        />
      </MemoryRouter>,
    );
  });
  return host;
};

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('HeatmapV2Tracks', () => {
  it('lists the tracks, the conspicuous one with a link to its measure event', async () => {
    const onSelect = vi.fn();
    const el = await show(HISTORY, onSelect);
    expect(el.querySelector('[data-testid="heatmap-v2-tracks-info"]')?.textContent).toBe('heatmap_v2_tracks_info');
    const links = [...el.querySelectorAll('[data-testid="heatmap-v2-track-event"]')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/staff/measure-events/?event=81']);
    expect(el.querySelectorAll('.heatmap-v2-track-badge')).toHaveLength(1);
    const firstCell = el.querySelector('.rdt_TableRow .rdt_TableCell') as HTMLElement;
    await act(async () => firstCell.click());
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('says when nothing is stored yet, and when snapshots of an earlier configuration wait for the next run', async () => {
    const empty = { ...HISTORY, snapshots: [], tracks: [] };
    let el = await show(empty);
    expect(el.querySelector('[data-testid="heatmap-v2-tracks-empty"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="heatmap-v2-tracks-table"]')).toBeNull();
    await act(async () => root?.unmount());
    host?.remove();
    el = await show({ ...empty, other_config: 12 });
    expect(el.querySelector('[data-testid="heatmap-v2-tracks-other"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="heatmap-v2-tracks-empty"]')).toBeNull();
  });
});
