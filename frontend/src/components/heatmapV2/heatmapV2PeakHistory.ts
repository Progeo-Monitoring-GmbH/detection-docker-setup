import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';

/**
 * GET /v1/location/<id>/heatmap_peaks/ (backend helper/heatmap_peak_tracks.py):
 * the stored maxima of a plan - one fixed reference configuration, a
 * snapshot every `block_hours` - and their tracks. Times: epoch ms.
 */
export type StoredPeak = {
  track: number | null;
  rank: number;
  x_m: number;
  y_m: number;
  value: number;
  /** How far it stands out: (value − median) / robust spread of the frame. */
  z: number | null;
  edge: boolean;
  sensor: number | null;
  sensor_name: string | null;
  /** The measure event it led to (staff page). */
  event: number | null;
};

type PeakSnapshot = { at: number; since: number; runs: number; peaks: StoredPeak[] };

export type TrackSummary = {
  track: number;
  first: number;
  last: number;
  /** Snapshots with this track. */
  count: number;
  /** Mean position (metres). */
  x_m: number;
  y_m: number;
  max_z: number | null;
  max_value: number;
  best_rank: number;
  sensor: number | null;
  sensor_name: string | null;
  edge_share: number;
  streak: number;
  events: number[];
  /** An event, or conspicuous long enough for one. */
  conspicuous: boolean;
};

export type PeakHistory = {
  location_id: number;
  lageplan_id: number;
  from: number;
  to: number;
  config: { method: string; quantity: string; ratio: boolean; count: number; lam: number };
  config_hash: string;
  algo_version: number;
  block_hours: number;
  z_min: number;
  streak_min: number;
  unit: string | null;
  spacing: number | null;
  /** Snapshots of an earlier configuration in the period - rebuilt by the next run. */
  other_config: number;
  snapshots: PeakSnapshot[];
  tracks: TrackSummary[];
};

/** Which tracks the map draws: the conspicuous ones, or every one seen at least twice. */
export type TrackFilter = 'conspicuous' | 'all';

/** A track on the map: its positions in time order (metres). */
export type MapTrack = {
  track: number;
  path: { x: number; y: number; at: number }[];
  conspicuous: boolean;
  selected: boolean;
};

/** The positions of every track over time, from the snapshots (ascending). */
export const trackPaths = (history: PeakHistory) => {
  const paths = new Map<number, MapTrack['path']>();
  for (const snapshot of history.snapshots) {
    for (const peak of snapshot.peaks) {
      if (peak.track == null) {
        continue;
      }
      const path = paths.get(peak.track) ?? [];
      path.push({ x: peak.x_m, y: peak.y_m, at: snapshot.at });
      paths.set(peak.track, path);
    }
  }
  return paths;
};

/**
 * The tracks the map draws: by `filter` (a single snapshot is no course -
 * "all" leaves those out), the selected one always.
 */
export const mapTracks = (history: PeakHistory, filter: TrackFilter, selected: number | null): MapTrack[] => {
  const paths = trackPaths(history);
  return history.tracks
    .filter((track) => track.track === selected || (filter === 'all' ? track.count > 1 : track.conspicuous))
    .map((track) => ({
      track: track.track,
      path: paths.get(track.track) ?? [],
      conspicuous: track.conspicuous,
      selected: track.track === selected,
    }))
    .filter((track) => track.path.length > 0);
};

/**
 * The stored maxima of plan `planId` in [from, to] - asked anew when one of
 * them changes, an older answer dropped. `enabled` false: nothing is asked.
 */
const useHeatmapPeaks = (
  locationId: number,
  planId: number | null,
  from: number,
  to: number,
  enabled: boolean,
) => {
  const auth = useAuth();
  const [history, setHistory] = useState<PeakHistory | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const serial = useRef(0);
  // Whole minutes: a page time that moves by milliseconds asks once.
  const key =
    enabled && planId != null
      ? `${locationId}/heatmap_peaks/?lageplan=${planId}&from=${Math.floor(from / 60_000) * 60_000}&to=${Math.floor(to / 60_000) * 60_000}`
      : null;

  useEffect(() => {
    if (!key) {
      // Off: an answer still on its way is dropped.
      serial.current += 1;
      return;
    }
    const mine = ++serial.current;
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${key}`,
      (response) => {
        if (mine !== serial.current) {
          return;
        }
        setHistory(response?.data as PeakHistory);
        setFailed(false);
        setLoading(false);
      },
      () => {
        if (mine !== serial.current) {
          return;
        }
        setHistory(null);
        setFailed(true);
        setLoading(false);
      },
    );
    // auth: the session, not a reason to load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Off: nothing - what was loaded before stays for the next time it is switched on.
  return key ? { history, loading, failed } : { history: null, loading: false, failed: false };
};

/**
 * The stored maxima of the viewer's plan in [from, to] (`show`: staff, a
 * surface, switched on): the table's filter, the picked track and the tracks
 * the map draws.
 */
export const useHeatmapTracks = (locationId: number, plan: { id: number } | null, from: number, to: number, show: boolean) => {
  const planId = plan?.id ?? null;
  const [trackFilter, setTrackFilter] = useState<TrackFilter>('conspicuous');
  const [pickedTrack, setSelectedTrack] = useState<number | null>(null);
  const peakHistory = useHeatmapPeaks(locationId, planId, from, to, show);
  const history = peakHistory.history;
  // Track numbers count on per plan: a pick stays while the period still has its track.
  const selectedTrack = history?.tracks.some((track) => track.track === pickedTrack) ? pickedTrack : null;
  const shownTracks = useMemo(
    () => (show && history && history.lageplan_id === planId ? mapTracks(history, trackFilter, selectedTrack) : null),
    [show, history, planId, trackFilter, selectedTrack],
  );
  const toggleTrack = (track: number) => setSelectedTrack((current) => (current === track ? null : track));
  return { ...peakHistory, show, trackFilter, setTrackFilter, selectedTrack, setSelectedTrack, shownTracks, toggleTrack };
};

export type HeatmapTracks = ReturnType<typeof useHeatmapTracks>;
