import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProfileRange } from './NoiseProfilePanel';
import { combinedPoints, namingOf } from './analyseDevices';
import { pairsOfPositions, sensorThresholdsOf } from './analyseSelection';
import type { DeviceKind, LocationDetail } from './locationTypes';
import useAnalyseEventLanes from './useAnalyseEventLanes';
import useAnalyseExports from './useAnalyseExports';
import useAnalyseFrames from './useAnalyseFrames';
import useAnalyseHotkeys from './useAnalyseHotkeys';
import { useAnalyseHeatmap, useAnalyseMeasurements, useSensorHistory } from './useAnalyseLoads';
import { useAnalysePlans } from './useAnalysePlans';
import { type useAnalyseAccess, type useAnalysePeriod, useLocationChoice } from './useAnalyseSettings';
import useAnalyseShown from './useAnalyseShown';
import useNoiseProfileState from './useNoiseProfileState';
import useSensorSelection from './useSensorSelection';
import useSensorSwitch from './useSensorSwitch';

const NO_FRAMES: number[] = [];

/** What a panel of `kind` offers: leak only gets the Störungsprofile, raw loads and switching sensors. */
export const analysePanelOffers = (
  access: ReturnType<typeof useAnalyseAccess>,
  kind: DeviceKind,
) => {
  const isSmartexIo = kind === 'climate';
  const offerNoiseProfiles = access.offerNoiseProfiles && !isSmartexIo;
  return {
    isSmartexIo,
    offerNoiseProfiles,
    rawQuery: offerNoiseProfiles ? access.rawQuery : '',
    canSwitchSensors: access.canSwitchSensors && !isSmartexIo,
  };
};

/**
 * The chart shows one device: the picked one (of this location), else the
 * backend's default - the device that measured last. Or all of them at
 * once ("Alle Geräte", analyseDevices.ts); picking one ends that.
 */
export const useDeviceChoice = (locationId: number) => {
  const [deviceId, pickDevice] = useLocationChoice<number>(locationId);
  const [allChoice, setAllChoice] = useLocationChoice<boolean>(locationId);
  return { deviceId, pickDevice, allDevices: allChoice ?? false, setAllChoice };
};

/**
 * Switching between one device and all of them: the pairs mean other
 * sensors in the other mode - the selection starts anew.
 */
export const deviceSwitchers = (
  choice: ReturnType<typeof useDeviceChoice>,
  changeSensors: (sensors: number[]) => void,
) => ({
  showAllDevices: (all: boolean) => {
    changeSensors([]);
    choice.setAllChoice(all);
  },
  showDevice: (id: number) => {
    if (choice.allDevices) {
      changeSensors([]);
      choice.setAllChoice(false);
    }
    choice.pickDevice(id);
  },
});

/**
 * The span a new profile is made from - picked with S + drag on the
 * measurements' time plots, moved / resized under the frame slider.
 */
export const useProfileRange = (locationId: number) => {
  const [profileRange, setProfileRange] = useLocationChoice<ProfileRange>(locationId);
  const clearProfileRange = useCallback(() => setProfileRange(null), [setProfileRange]);
  return { profileRange, setProfileRange, clearProfileRange };
};

/** The pair labels of the combined rows ("Alle Geräte") - none for one device. */
const useSensorNaming = (layout: Parameters<typeof namingOf>[0] | null | undefined) => {
  const { t } = useTranslation();
  const pairLabel = t('measurement_compare_pair_label');
  return useMemo(() => (layout ? namingOf(layout, pairLabel) : null), [layout, pairLabel]);
};

/**
 * The period's data of a panel, in load order: its plans, exports, the
 * measurements, the Störungsprofile, the heatmap (reloaded when a profile,
 * threshold or sensor changed: `invalidateHeatmap`), one sensor's history
 * and what of it is shown.
 */
export const useAnalysePeriodData = ({
  location,
  locationId,
  isSmartexIo,
  mixed,
  days,
  period,
  device,
  rawQuery,
  offerNoiseProfiles,
}: {
  location: LocationDetail | null;
  locationId: number;
  isSmartexIo: boolean;
  mixed: boolean;
  days: number;
  period: ReturnType<typeof useAnalysePeriod>;
  device: ReturnType<typeof useDeviceChoice>;
  rawQuery: string;
  offerNoiseProfiles: boolean;
}) => {
  const { resolution, meanWindow, heatProfile } = period;
  // Bumped when a profile, threshold or sensor changed: the heatmap reloads.
  const [noiseRevision, setNoiseRevision] = useState(0);
  const plans = useAnalysePlans(location, locationId);
  // The heatmaps (the period's and the comparison's) of a location with
  // climate sensors too: the leak devices only.
  const heatQuery = mixed && !isSmartexIo ? `${plans.planQuery}&kind=leak` : plans.planQuery;
  const exports = useAnalyseExports(locationId, location?.project_id);
  const loadOptions = { locationId, enabled: !isSmartexIo, days, resolution };
  const loads = useAnalyseMeasurements({
    ...loadOptions,
    deviceId: device.deviceId,
    allDevices: device.allDevices,
    rawQuery,
  });
  const { measurements, shownDevice, layout } = loads;
  const sensorNaming = useSensorNaming(layout);
  const noise = useNoiseProfileState({
    locationId,
    offer: offerNoiseProfiles,
    shownDevice,
  });
  const { displayMask, heatNoiseQuery } = noise;
  const heatmapLoad = useAnalyseHeatmap({
    ...loadOptions,
    planQuery: heatQuery,
    heatProfile,
    heatNoiseQuery,
    revision: noiseRevision,
  });
  const { heatmap, clearHeatmapCache } = heatmapLoad;
  const invalidateHeatmap = useCallback(() => {
    clearHeatmapCache();
    setNoiseRevision((revision) => revision + 1);
  }, [clearHeatmapCache]);
  const sensorHistory = useSensorHistory({ locationId, shownDevice, rawQuery });
  const shown = useAnalyseShown({
    heatmap,
    heatmapLoading: heatmapLoad.heatmapLoading,
    planId: plans.planId,
    measurements,
    historyRows: sensorHistory.rows,
    displayMask,
    meanWindow,
  });
  return {
    plans,
    heatQuery,
    loadOptions,
    exports,
    loads,
    sensorNaming,
    noise,
    noiseRevision,
    heatmapLoad,
    invalidateHeatmap,
    sensorHistory,
    shown,
  };
};

/**
 * The frame slider's frames and (staff) the measure events found in the
 * period - lanes on the slider, loaded after the heatmap and the
 * measurements (they come first).
 */
export const useAnalyseTimeline = ({
  isSmartexIo,
  isStaff,
  locationId,
  data: { heatmapLoad, loads },
}: {
  isSmartexIo: boolean;
  isStaff: boolean;
  locationId: number;
  data: ReturnType<typeof useAnalysePeriodData>;
}) => {
  const frames = useAnalyseFrames({
    isSmartexIo,
    heatmap: heatmapLoad.heatmap,
    measurements: loads.measurements,
  });
  const eventLanes = useAnalyseEventLanes({
    enabled: isStaff && !isSmartexIo,
    ready: !heatmapLoad.heatmapLoading && !loads.measurementsLoading,
    locationId,
    frameSeconds: frames.frameSeconds,
    devices: loads.devices,
  });
  return { frames, eventLanes };
};

/**
 * Leak: the heatmap and the measurements of the period are there (or
 * failed) - an empty or refused one must not keep the other tab waiting.
 * Climate: its charts report it (AnalyseClimateSection).
 * A new period: its loads start in this commit's effects - the flags
 * still tell the old one's, so wait for the next render (a cached period
 * shows at once and renders again, too).
 */
export const useReportLeakReady = ({
  days,
  isSmartexIo,
  data: { heatmapLoad, loads },
  onReady,
}: {
  days: number;
  isSmartexIo: boolean;
  data: ReturnType<typeof useAnalysePeriodData>;
  onReady: () => void;
}) => {
  const { heatmap } = heatmapLoad;
  const { measurements } = loads;
  const leakLoaded = !heatmapLoad.heatmapLoading && !loads.measurementsLoading;
  const loadedDays = useRef(days);
  useEffect(() => {
    if (loadedDays.current !== days) {
      loadedDays.current = days;
      return;
    }
    if (!isSmartexIo && leakLoaded) {
      onReady();
    }
  }, [days, heatmap, isSmartexIo, leakLoaded, measurements, onReady]);
};

/**
 * The plan's sensors and the measurements' second plot (analyseSelection)
 * - all devices: on the pairs of the combined rows - with the picked
 * sensors, their own thresholds, switching them on / off and the hovered
 * measure event's sensors as pairs.
 */
export const useAnalyseSensors = ({
  locationId,
  data: { heatmapLoad, loads, invalidateHeatmap },
  onDevice,
  eventSensors = null,
}: {
  locationId: number;
  data: ReturnType<typeof useAnalysePeriodData>;
  onDevice: (id: number) => void;
  /** A hovered measure event's sensors (plan positions) - null: none. */
  eventSensors?: readonly number[] | null;
}) => {
  const { heatmap } = heatmapLoad;
  const { layout, shownDevice, devices } = loads;
  const points = useMemo(() => {
    const planPoints = heatmap?.sensor_points ?? [];
    return layout ? combinedPoints(planPoints, layout) : planPoints;
  }, [heatmap, layout]);
  const selection = useSensorSelection({
    points,
    shownDevice,
    deviceIds: devices.map((device) => device.id),
    onDevice,
  });
  // The alarm thresholds on the first measurement plot: the own ones of
  // the shown device's sensors (pair index).
  const sensorThresholds = useMemo(
    () => sensorThresholdsOf(points, shownDevice),
    [points, shownDevice],
  );
  const sensorSwitch = useSensorSwitch({
    locationId,
    points,
    shownDevice,
    deviceCount: devices.length,
    sensors: selection.sensors,
    onSwitched: invalidateHeatmap,
  });
  // The hovered measure event's sensors on the measurement plots (pair index).
  const eventPairs = useMemo(
    () => (eventSensors ? pairsOfPositions(points, eventSensors, shownDevice) : null),
    [points, eventSensors, shownDevice],
  );
  return { selection, sensorThresholds, sensorSwitch, eventPairs };
};

/** A preloaded (hidden) tab listens to no keys - they are the shown one's. */
export const usePanelHotkeys = ({
  visible,
  frames,
  planHotkeys,
  plans,
  rangeClear,
  onRangeClear,
}: {
  visible: boolean;
  frames: ReturnType<typeof useAnalyseFrames>;
  /** Keys 1-9 pick the heatmap's Lageplan. */
  planHotkeys: boolean;
  plans: ReturnType<typeof useAnalysePlans>;
  /** Escape clears the profile range. */
  rangeClear: boolean;
  onRangeClear: () => void;
}) =>
  useAnalyseHotkeys({
    frameSeconds: visible ? frames.frameSeconds : NO_FRAMES,
    frameTime: frames.frameTime,
    onFrameTime: frames.setFrameTime,
    planHotkeys: planHotkeys && visible,
    plans: plans.plans,
    onPlan: plans.pickPlan,
    rangeClear: visible && rangeClear,
    onRangeClear,
  });
