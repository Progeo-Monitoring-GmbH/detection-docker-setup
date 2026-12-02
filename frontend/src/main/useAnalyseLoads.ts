import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import {
  type AuthContextType,
  useAuth,
} from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { useLatestRef } from '../components/ui/useLatestRef';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import {
  type HeatProfile,
  heatProfileQuery,
  type SensorHeatmapResponse,
} from '../components/device/sensorHeatmapTypes';
import type { MeasurementCompareRow } from '../components/device/MeasurementSamplesCompareChart.tsx';
import { TIME_RANGE_DAYS } from './timeRanges';
import {
  cutHeatmap,
  cutMeasurements,
  type MeasurementsLoad,
} from './analyseCache';
import { combinedLoad, type DeviceSpan } from './analyseDevices';
import {
  deviceQuery,
  heatmapComplete,
  type LoadCache,
  measurementRowsOf,
  measurementsLoadOf,
  recallLoad,
  rememberLoad,
} from './analyseLoads';

/** Staff: the selected sensors' history (second plot) - the last 3 months,
 * in as many measurements as the backend gives (its limit). */
export const SENSOR_HISTORY_DAYS = TIME_RANGE_DAYS['90d'];
const MAX_HISTORY_MEASUREMENTS = 2000;

export type AnalyseDevice = { id: number; display_name: string };

type HeatmapOptions = {
  locationId: number;
  /** smartex io objects have no heatmap of their own. */
  enabled: boolean;
  days: number;
  resolution: number;
  planQuery: string;
  heatProfile: HeatProfile;
  /** The backend cleans the heatmap (useNoiseProfileState.ts). */
  heatNoiseQuery: string;
  /** Bumped when a profile / threshold / sensor changed - load again. */
  revision: number;
};

/** One period's load: from the cache (at once, cut to the period), else
 * requested and kept (analyseLoads.ts). */
type PeriodGet<T> = {
  auth: AuthContextType;
  cache: LoadCache<T>;
  key: string;
  days: number;
  limit: number;
  url: string;
  cut: (value: T, fromMs: number) => T;
  parse: (data: unknown) => T | null;
  complete: (value: T) => boolean;
  /** Not in the cache: the request starts. */
  onRequest?: () => void;
  /** null: the answer had no data. */
  done: (value: T | null) => void;
  failed: (error: unknown) => void;
};

const getPeriodLoad = <T>(get: PeriodGet<T>) => {
  const { cache, key, days, limit } = get;
  const cached = recallLoad(cache, key, days, limit, get.cut);
  if (cached) {
    get.done(cached);
    return;
  }
  get.onRequest?.();
  void axiosConfig.perform_get(
    get.auth,
    get.url,
    (response) => {
      const value = get.parse(response?.data);
      if (value) {
        rememberLoad(cache, key, {
          days,
          limit,
          complete: get.complete(value),
          value,
        });
      }
      get.done(value);
    },
    get.failed,
  );
};

/** Only the newest request may set the data: `start()` begins one and
 * returns whether it is still the newest. */
const useNewestRequest = () => {
  const request = useRef(0);
  return useCallback(() => {
    const current = ++request.current;
    return () => current === request.current;
  }, []);
};

/** The loads kept by period (analyseLoads.ts) - cleared when a profile
 * changed. */
const useLoadCache = <T>() => {
  const cache = useRef<LoadCache<T>>(new Map());
  const clearCache = useCallback(() => cache.current.clear(), []);
  return { cache, clearCache };
};

/** How heatmap loads are read, judged complete and cut to a shorter period. */
const HEATMAP_LOADS = {
  cut: (value: SensorHeatmapResponse, fromMs: number) =>
    cutHeatmap(value, fromMs) ?? value,
  parse: (data: unknown) => (data || null) as SensorHeatmapResponse | null,
  complete: heatmapComplete,
};

/**
 * The location heatmap of the period. Loads by period are kept - switching
 * back, or to a shorter period inside a complete longer load, needs no
 * request (analyseCache). Only the newest request may set the data -
 * switching periods quickly must not let a slower, older response win.
 */
export const useAnalyseHeatmap = (options: HeatmapOptions) => {
  const { locationId, enabled, days, resolution } = options;
  const { planQuery, heatProfile, heatNoiseQuery, revision } = options;
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [heatmap, setHeatmap] = useState<SensorHeatmapResponse | null>(null);
  const [heatmapLoading, setHeatmapLoading] = useState(true);
  const startRequest = useNewestRequest();
  const { cache, clearCache: clearHeatmapCache } =
    useLoadCache<SensorHeatmapResponse>();

  const loadHeatmap = useCallback(() => {
    if (!enabled) {
      return;
    }
    const isCurrent = startRequest();
    getPeriodLoad({
      ...HEATMAP_LOADS,
      auth,
      cache: cache.current,
      key: `${locationId}:${planQuery}:${heatProfile}:${heatNoiseQuery}`,
      days,
      limit: resolution,
      url: `/v1/location/${locationId}/heatmap/?days=${days}&limit=${resolution}${planQuery}${heatProfileQuery(heatProfile)}${heatNoiseQuery}`,
      onRequest: () => setHeatmapLoading(true),
      done: (data) => {
        if (isCurrent()) {
          setHeatmap(data);
          setHeatmapLoading(false);
        }
      },
      failed: (error) => {
        if (isCurrent()) {
          showRequestError(enqueueSnackbar, 'Could not load heatmap', error);
          setHeatmapLoading(false);
        }
      },
    });
    // revision: a changed profile - the cache was cleared, load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    auth,
    days,
    enabled,
    enqueueSnackbar,
    heatProfile,
    heatNoiseQuery,
    locationId,
    revision,
    planQuery,
    resolution,
    startRequest,
  ]);

  useEffect(() => {
    loadHeatmap();
  }, [loadHeatmap]);

  return { heatmap, heatmapLoading, loadHeatmap, clearHeatmapCache };
};

type MeasurementsOptions = {
  locationId: number;
  /** smartex io objects have their climate charts instead. */
  enabled: boolean;
  days: number;
  resolution: number;
  /** The picked device; null: the backend's default (measured last). */
  deviceId: number | null;
  /** Every device of the location at once (analyseDevices.ts) - once
   * there is more than one; the picked device is kept for later. */
  allDevices: boolean;
  /** Staff: `&raw=1` - cleaned here (noiseProfiles.ts). */
  rawQuery: string;
};

type ShownLoad = MeasurementsLoad & {
  /** All devices: where each one's pairs sit; null: one device. */
  layout: DeviceSpan[] | null;
};

const EMPTY_LOAD: ShownLoad = {
  rows: [],
  total: 0,
  devices: [],
  device: null,
  offline: [],
  layout: null,
};

/** How measurement loads are read, judged complete and cut to a shorter
 * period. measurementsLoadOf always gives a load. */
const MEASUREMENT_LOADS = {
  cut: cutMeasurements,
  parse: (data: unknown) =>
    measurementsLoadOf(data as Parameters<typeof measurementsLoadOf>[0]),
  complete: (loaded: MeasurementsLoad) => loaded.total <= loaded.rows.length,
};

type DeviceLoad = (
  device: number | null,
  query: string,
  done: (load: MeasurementsLoad) => void,
  failed: (error: unknown) => void,
) => void;

/** One device's measurements of the period: from the cache (at once), else
 * requested - kept by period and device like the heatmap. */
const useDeviceLoad = ({
  locationId,
  days,
  resolution,
}: Pick<MeasurementsOptions, 'locationId' | 'days' | 'resolution'>) => {
  const auth = useAuth();
  const { cache, clearCache } = useLoadCache<MeasurementsLoad>();
  const deviceLoad: DeviceLoad = useCallback(
    (device, query, done, failed) =>
      getPeriodLoad({
        ...MEASUREMENT_LOADS,
        auth,
        cache: cache.current,
        key: `${locationId}:${device ?? 'default'}:${query}`,
        days,
        limit: resolution,
        url: `/v1/location/${locationId}/measurements/?days=${days}&limit=${resolution}${deviceQuery(device)}${query}`,
        done: (loaded) => done(loaded as MeasurementsLoad),
        failed,
      }),
    [auth, cache, days, locationId, resolution],
  );
  return { deviceLoad, clearCache };
};

/** Every device's load (one request each, from the same cache), shown as
 * one set of rows once all are there. Cleaned by the backend (its active
 * profiles) - a staff's draft or tried-out profile is one device's. */
const loadAllDevices = (
  devices: MeasurementsLoad['devices'],
  deviceLoad: DeviceLoad,
  show: (load: ShownLoad) => void,
  failed: (error: unknown) => void,
) => {
  const loads: (MeasurementsLoad | null)[] = devices.map(() => null);
  let missing = devices.length;
  devices.forEach((device, index) =>
    deviceLoad(
      device.id,
      '',
      (loaded) => {
        loads[index] = loaded;
        missing -= 1;
        if (missing > 0) {
          return;
        }
        const combined = combinedLoad(
          devices.map((entry, slot) => ({
            device: entry.id,
            name: entry.display_name,
            rows: loads[slot]?.rows ?? [],
            total: loads[slot]?.total ?? 0,
            offline: loads[slot]?.offline ?? [],
          })),
        );
        show({ ...combined, devices, device: null });
      },
      failed,
    ),
  );
};

/** The handlers of one measurements load: the first answer settles it,
 * and only while it is the newest request. */
const settlingHandlers = (
  isCurrent: () => boolean,
  setLoad: (next: ShownLoad) => void,
  setLoading: (loading: boolean) => void,
  showError: (error: unknown) => void,
) => {
  let settled = false;
  return {
    show: (next: ShownLoad) => {
      if (isCurrent()) {
        settled = true;
        setLoad(next);
        setLoading(false);
      }
    },
    failed: (error: unknown) => {
      if (isCurrent() && !settled) {
        settled = true;
        showError(error);
        setLoading(false);
      }
    },
    /** Still waiting for a response (not all from the cache): loading. */
    awaitAnswer: () => {
      if (!settled && isCurrent()) {
        setLoading(true);
      }
    },
  };
};

/** What useAnalyseMeasurements hands out of the shown load. */
const shownMeasurements = (load: ShownLoad) => ({
  measurements: load.rows,
  measurementTotal: load.total,
  devices: load.devices as AnalyseDevice[],
  shownDevice: load.device,
  shownDeviceName:
    load.devices.find((device) => device.id === load.device)?.display_name ??
    null,
  /** All devices: where each one's pairs sit (analyseDevices.ts). */
  layout: load.layout,
  /** Spans without a measurement for over 24 h (all devices: of any). */
  offline: load.offline,
});

/**
 * The measurements of one device over the period, with the location's
 * devices and the one shown - kept by period and device like the heatmap.
 * Switching the device reloads only these. `allDevices`: every device's,
 * one request each (from the same cache), as one set of rows.
 */
export const useAnalyseMeasurements = (options: MeasurementsOptions) => {
  const { enabled, deviceId, allDevices, rawQuery } = options;
  const { enqueueSnackbar } = useSnackbar();
  const [load, setLoad] = useState<ShownLoad>(EMPTY_LOAD);
  const [measurementsLoading, setMeasurementsLoading] = useState(true);
  const startRequest = useNewestRequest();
  const { deviceLoad, clearCache } = useDeviceLoad(options);
  // The devices to combine - known from the load before (the button is
  // offered only then). A key, so a new load of them doesn't load again.
  const devicesKey = load.devices.map((device) => device.id).join(',');
  const combineKey = allDevices && load.devices.length > 1 ? devicesKey : '';
  const devicesRef = useLatestRef(load.devices);

  const loadMeasurements = useCallback(() => {
    if (!enabled) {
      return;
    }
    const { show, failed, awaitAnswer } = settlingHandlers(
      startRequest(),
      setLoad,
      setMeasurementsLoading,
      (error) =>
        showRequestError(enqueueSnackbar, 'Could not load measurements', error),
    );
    if (combineKey) {
      loadAllDevices(devicesRef.current, deviceLoad, show, failed);
    } else {
      deviceLoad(
        deviceId,
        rawQuery,
        (loaded) => show({ ...loaded, layout: null }),
        failed,
      );
    }
    awaitAnswer();
  }, [
    enabled,
    enqueueSnackbar,
    combineKey,
    devicesRef,
    deviceLoad,
    deviceId,
    rawQuery,
    startRequest,
  ]);

  useEffect(() => {
    loadMeasurements();
  }, [loadMeasurements]);

  return {
    ...shownMeasurements(load),
    measurementsLoading,
    loadMeasurements,
    clearMeasurementsCache: clearCache,
  };
};

/**
 * Staff: the shown device's last 3 months for the second plot - by location
 * and device, so another one's history is never shown.
 */
export const useSensorHistory = ({
  locationId,
  shownDevice,
  rawQuery,
}: {
  locationId: number;
  shownDevice: number | null;
  rawQuery: string;
}) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [history, setHistory] = useState<{
    key: string;
    rows: MeasurementCompareRow[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const key = `${locationId}:${shownDevice}`;
  const rows = history?.key === key ? history.rows : null;

  const toggle = () => {
    if (rows) {
      setHistory(null);
      return;
    }
    setLoading(true);
    const current = ++request.current;
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${locationId}/measurements/?days=${SENSOR_HISTORY_DAYS}&limit=${MAX_HISTORY_MEASUREMENTS}${deviceQuery(shownDevice)}${rawQuery}`,
      (response) => {
        if (current === request.current) {
          setHistory({ key, rows: measurementRowsOf(response?.data) });
          setLoading(false);
        }
      },
      (error) => {
        if (current === request.current) {
          showRequestError(
            enqueueSnackbar,
            'Could not load the sensor history',
            error,
          );
          setLoading(false);
        }
      },
    );
  };

  const clear = useCallback(() => setHistory(null), []);

  return { rows, loading, toggle, clear };
};
