import { useState } from 'react';
import { useFullscreen } from '../components/ui/kit/Fullscreen';
import type { DeviceKind, LocationDetail } from './locationTypes';
import type { ProfileRange } from './NoiseProfilePanel';
import { TIME_RANGE_DAYS, type TimeRange } from './timeRanges';
import useAnalyseArchive from './useAnalyseArchive';
import useAnalyseCompare from './useAnalyseCompare';
import { useAnalyseEventModal } from './useAnalyseEventModal';
import {
  analysePanelOffers,
  deviceSwitchers,
  useAnalysePeriodData,
  useAnalyseSensors,
  useAnalyseTimeline,
  useDeviceChoice,
  usePanelHotkeys,
  useProfileRange,
  useReportLeakReady,
} from './useAnalysePanelData';
import type { useAnalyseAccess, useAnalysePeriod } from './useAnalyseSettings';

type AnalysePanelInput = {
  location: LocationDetail | null;
  locationId: number;
  kind: DeviceKind;
  mixed: boolean;
  range: TimeRange;
  access: ReturnType<typeof useAnalyseAccess>;
  period: ReturnType<typeof useAnalysePeriod>;
  onReady: () => void;
  visible: boolean;
};

type Offers = ReturnType<typeof analysePanelOffers>;

/**
 * The period's data and its timeline: heatmap, measurements, the frames,
 * the events (with their modal) and the comparison with an earlier period.
 */
const useAnalysePanelLoads = (
  { location, locationId, mixed, period, access }: AnalysePanelInput,
  offers: Offers,
  days: number,
  device: ReturnType<typeof useDeviceChoice>,
) => {
  const { isSmartexIo, offerNoiseProfiles, rawQuery } = offers;
  const data = useAnalysePeriodData({
    location,
    locationId,
    isSmartexIo,
    mixed,
    days,
    period,
    device,
    rawQuery,
    offerNoiseProfiles,
  });
  const { noise, shown, loads } = data;
  const { frames, eventLanes } = useAnalyseTimeline({
    isSmartexIo,
    isStaff: access.isStaff,
    locationId,
    data,
  });
  const eventModal = useAnalyseEventModal(eventLanes);
  const comparison = useAnalyseCompare({
    ...data.loadOptions,
    measurementRange: period.measurementRange,
    heatProfile: period.heatProfile,
    shownDevice: loads.shownDevice,
    heatNoiseQuery: noise.heatNoiseQuery,
    revision: data.noiseRevision,
    planQuery: data.heatQuery,
    rawQuery,
    layout: loads.layout,
    displayMask: noise.displayMask,
    meanWindow: period.meanWindow,
    shownHeatmap: shown.shownHeatmap,
  });
  return { data, frames, eventModal, comparison };
};

type PanelLoads = ReturnType<typeof useAnalysePanelLoads>;

/** The archive of the shown device (or the span picked for a profile). */
const usePanelArchive = (locationId: number, profileRange: ProfileRange | null, { data, comparison }: PanelLoads) => {
  const { loads, heatmapLoad } = data;
  return useAnalyseArchive({
    locationId,
    profileRange,
    shownDevice: loads.shownDevice,
    // Load everything again - staff who hide archived ones no longer see them.
    onArchived: () => {
      heatmapLoad.clearHeatmapCache();
      loads.clearMeasurementsCache();
      data.sensorHistory.clear();
      heatmapLoad.loadHeatmap();
      loads.loadMeasurements();
      comparison.loadCompare();
    },
  });
};

/** All state of one Analyse panel - the useAnalyse* hooks in their order. */
const useAnalysePanel = (input: AnalysePanelInput) => {
  const { locationId, access, visible, onReady } = input;
  // Leak only: the Störungsprofile, raw loads and switching sensors.
  const offers = analysePanelOffers(access, input.kind);
  const days = TIME_RANGE_DAYS[input.range];
  // The heatmap on the whole screen (phones: the only way to read it).
  const heatmapFullscreen = useFullscreen();
  // The heatmap card is foldable - its height is the page's largest block.
  const [heatmapOpen, setHeatmapOpen] = useState(true);
  // The measurements' zoomed time span - a band on the slider.
  const [chartZoom, setChartZoom] = useState<{ from: number; to: number } | null>(null);
  const device = useDeviceChoice(locationId);
  const profile = useProfileRange(locationId);
  const panelLoads = useAnalysePanelLoads(input, offers, days, device);
  const { data, frames } = panelLoads;
  useReportLeakReady({ days, isSmartexIo: offers.isSmartexIo, data, onReady });
  const sensors = useAnalyseSensors({
    locationId,
    data,
    onDevice: device.pickDevice,
    eventSensors: panelLoads.eventModal.hoveredSensors,
  });
  const switchers = deviceSwitchers(device, sensors.selection.changeSensors);
  const archive = usePanelArchive(locationId, profile.profileRange, panelLoads);
  // Keys 1-9 pick the heatmap's Lageplan - while there is more than one.
  const planHotkeys = !offers.isSmartexIo && data.plans.plans.length > 1;
  usePanelHotkeys({
    visible,
    frames,
    planHotkeys,
    plans: data.plans,
    rangeClear: offers.offerNoiseProfiles && profile.profileRange != null,
    onRangeClear: profile.clearProfileRange,
  });
  return {
    ...panelLoads,
    ...offers,
    ...profile,
    ...sensors,
    ...switchers,
    isStaff: access.isStaff,
    days,
    device,
    archive,
    planHotkeys,
    heatmapFullscreen,
    heatmapOpen,
    toggleHeatmap: () => setHeatmapOpen((open) => !open),
    chartZoom,
    setChartZoom,
  };
};

export type AnalysePanelState = ReturnType<typeof useAnalysePanel>;

export default useAnalysePanel;
