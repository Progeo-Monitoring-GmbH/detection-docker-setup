import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFullscreen } from '../components/ui/kit/Fullscreen';
import AnalyseActions from './AnalyseActions';
import AnalyseClimateSection from './AnalyseClimateSection';
import AnalyseDeviceSection from './AnalyseDeviceSection';
import AnalyseFrameControl from './AnalyseFrameControl';
import AnalyseNoiseBadge from './AnalyseNoiseBadge';
import MeasureEventsLink from './MeasureEventsLink';
import { noiseBadgeOf } from './analyseNoiseView';
import { pageKeyHintsOf, pageTipsOf } from './analysePageHelp';
import type { DeviceKind, LocationDetail } from './locationTypes';
import type { ProfileRange } from './NoiseProfilePanel';
import { TIME_RANGE_DAYS, type TimeRange } from './timeRanges';
import useAnalyseArchive from './useAnalyseArchive';
import useAnalyseCompare from './useAnalyseCompare';
import { useAnalyseEventModal } from './useAnalyseEventModal';
import { SENSOR_HISTORY_DAYS } from './useAnalyseLoads';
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
import { productStatusProfile } from './projectType';

const MOBILE_WIDTH = 860;

const isMobileWidth = () =>
  typeof window !== 'undefined' && window.innerWidth < MOBILE_WIDTH;

/**
 * The frame slider's Störungsprofil parts - leak staff only: the badge of
 * what the measurements show, and the span a new profile is made from.
 */
const frameNoiseProps = (
  offerNoiseProfiles: boolean,
  badge: ReturnType<typeof noiseBadgeOf> | null,
  profileRange: ProfileRange | null,
  setProfileRange: (range: ProfileRange | null) => void,
) => ({
  noiseBadge: badge ? <AnalyseNoiseBadge badge={badge} /> : null,
  selection: offerNoiseProfiles ? profileRange : null,
  onSelectionChange: offerNoiseProfiles ? setProfileRange : undefined,
});

type AnalysePanelProps = {
  location: LocationDetail | null;
  locationId: number;
  /** What this panel shows: the leak heatmap and samples, or the climate
   * charts (smartex io). */
  kind: DeviceKind;
  /** The location has both kinds (tabs): the leak panel asks for the leak
   * devices only, the climate one shows no climate heatmap and no exports. */
  mixed: boolean;
  /** The period this panel loads - the page's, a hidden tab's after the
   * shown one has it (DeviceKindTabs). */
  range: TimeRange;
  access: ReturnType<typeof useAnalyseAccess>;
  /** The page's period settings - one for both tabs. */
  period: ReturnType<typeof useAnalysePeriod>;
  /** The period's data is there (or failed) - the other tab loads then. */
  onReady: () => void;
  /** Shown (not a preloaded tab): only then its keys work. */
  visible?: boolean;
};

/**
 * One kind of the Analyse page: the heatmap plus the measurements of the
 * location's devices over the period, or the climate heatmap and charts of
 * smartex io sensors (AnalyseClimateSection) - with its frame slider and,
 * for leak, the exports, archive and Störungsprofile. The state lives in
 * the useAnalyse* hooks.
 */
const AnalysePanel = ({
  location,
  locationId,
  kind,
  mixed,
  range,
  access,
  period,
  onReady,
  visible = true,
}: AnalysePanelProps) => {
  const { t } = useTranslation();
  const { isStaff } = access;
  // Leak only: the Störungsprofile, raw loads and switching sensors.
  const { isSmartexIo, offerNoiseProfiles, rawQuery, canSwitchSensors } =
    analysePanelOffers(access, kind);
  const { resolution, meanWindow, heatProfile } = period;
  const days = TIME_RANGE_DAYS[range];
  // The heatmap on the whole screen (phones: the only way to read it).
  const heatmapFullscreen = useFullscreen();
  // The heatmap card is foldable - its height is the page's largest block.
  const [heatmapOpen, setHeatmapOpen] = useState(true);
  // The measurements' zoomed time span - a band on the slider.
  const [chartZoom, setChartZoom] = useState<{
    from: number;
    to: number;
  } | null>(null);
  const device = useDeviceChoice(locationId);
  const { profileRange, setProfileRange, clearProfileRange } =
    useProfileRange(locationId);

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
  const { plans, exports, loads, noise, heatmapLoad, shown, invalidateHeatmap } = data;
  const { measurements, shownDevice, layout } = loads;
  const { heatmap, clearHeatmapCache } = heatmapLoad;

  const { frames, eventLanes } = useAnalyseTimeline({
    isSmartexIo,
    isStaff,
    locationId,
    data,
  });
  const { frameTime, setFrameTime, frameSeconds } = frames;
  const eventModal = useAnalyseEventModal(eventLanes);

  const comparison = useAnalyseCompare({
    ...data.loadOptions,
    measurementRange: period.measurementRange,
    heatProfile,
    shownDevice,
    heatNoiseQuery: noise.heatNoiseQuery,
    revision: data.noiseRevision,
    planQuery: data.heatQuery,
    rawQuery,
    layout,
    displayMask: noise.displayMask,
    meanWindow,
    shownHeatmap: shown.shownHeatmap,
  });

  useReportLeakReady({ days, isSmartexIo, data, onReady });

  const { selection, sensorThresholds, sensorSwitch } = useAnalyseSensors({
    locationId,
    data,
    onDevice: device.pickDevice,
  });
  const { showAllDevices, showDevice } = deviceSwitchers(device, selection.changeSensors);

  // The alarm thresholds on the first measurement plot: the location's (the
  // shown device's sensors' own ones: sensorThresholds).
  const alarmThreshold =
    heatmap?.location?.alarm_threshold ?? location?.alarm_threshold ?? null;
  const archive = useAnalyseArchive({
    locationId,
    profileRange,
    shownDevice,
    // Load everything again - staff who hide archived ones no longer see them.
    onArchived: () => {
      clearHeatmapCache();
      loads.clearMeasurementsCache();
      data.sensorHistory.clear();
      heatmapLoad.loadHeatmap();
      loads.loadMeasurements();
      comparison.loadCompare();
    },
  });

  // Keys 1-9 pick the heatmap's Lageplan - while there is more than one.
  const planHotkeys = !isSmartexIo && plans.plans.length > 1;
  usePanelHotkeys({
    visible,
    frames,
    planHotkeys,
    plans,
    rangeClear: offerNoiseProfiles && profileRange != null,
    onRangeClear: clearProfileRange,
  });

  const badge = offerNoiseProfiles
    ? noiseBadgeOf(t, noise.noiseView, noise.activeProfile, noise.testedProfile)
    : null;

  return (
    <div className="d-flex flex-column gap-4">
      <MeasureEventsLink isStaff={isStaff} projectId={location?.project_id} />
      {/* The exports and the archive are the leak data's - not in the Klima tab. */}
      {!(isSmartexIo && mixed) && (
        <AnalyseActions
          offerNoiseProfiles={offerNoiseProfiles}
          exportMessage={exports.exportMsg}
          exportingPdf={exports.exportingPdf}
          onExportCsv={exports.exportCsv}
          onExportRawCsv={exports.exportRawCsv}
          onExportPdf={exports.exportPdf}
          onOpenArchive={() =>
            archive.setArchiveDialog({ allDevices: false, archive: true })
          }
          profileRange={profileRange}
          confirmDisable={sensorSwitch.confirmDisable}
          onConfirmDisableChange={sensorSwitch.setConfirmDisable}
          selectedEnabled={sensorSwitch.selectedEnabled}
          switchingSensors={sensorSwitch.switchingSensors}
          onSwitchSensors={sensorSwitch.switchSensors}
          archiveDialog={archive.archiveDialog}
          onArchiveDialogChange={archive.setArchiveDialog}
          archiveCounts={archive.archiveCounts}
          shownDevice={shownDevice}
          shownDeviceName={loads.shownDeviceName}
          archiving={archive.archiving}
          onApplyArchive={archive.applyArchive}
        />
      )}

      <AnalyseFrameControl
        mobile={isMobileWidth()}
        isSmartexIo={isSmartexIo}
        rangeOptions={period.rangeOptions}
        range={range}
        onRangeChange={(value) => {
          period.setSelectedRange(value);
          setFrameTime(null);
        }}
        resolution={resolution}
        onResolutionChange={period.setResolution}
        meanWindow={meanWindow}
        onMeanWindowChange={period.setMeanWindow}
        offlineSpans={isSmartexIo ? undefined : loads.offline}
        compareOptions={comparison.compareOptions}
        compare={comparison.compare}
        onCompareChange={comparison.setCompareDays}
        loading={heatmapLoad.heatmapLoading || loads.measurementsLoading}
        hasLoadedData={Boolean(heatmap || measurements.length > 0)}
        frameSeconds={frameSeconds}
        frameIndex={frames.frameIndex}
        onTimeChange={setFrameTime}
        events={eventModal.events}
        chartZoom={chartZoom}
        {...frameNoiseProps(offerNoiseProfiles, badge, profileRange, setProfileRange)}
        keyHints={pageKeyHintsOf(t, {
          planHotkeys,
          planCount: plans.plans.length,
          offerNoiseProfiles,
        })}
        tips={pageTipsOf(t, {
          offerNoiseProfiles,
          hasDraft: noise.shownDraft != null,
          hasRange: profileRange != null,
          noiseView: noise.noiseView,
          activeName: noise.activeProfile?.name ?? null,
        })}
      />

      {isSmartexIo ? (
        <AnalyseClimateSection
          locationId={locationId}
          range={range}
          showBattery={isStaff}
          time={frameTime}
          onTimeChange={setFrameTime}
          frameTime={frames.frameMs}
          onHeatmapFrames={frames.setClimateHeatmapFrames}
          onChartFrames={frames.setClimateChartFrames}
          withHeatmap={!mixed}
          onReady={onReady}
        />
      ) : (
        <AnalyseDeviceSection
          locationId={locationId}
          projectId={location?.project_id}
          isStaff={isStaff}
          canSwitchSensors={canSwitchSensors}
          offerNoiseProfiles={offerNoiseProfiles}
          range={range}
          heatmapFullscreen={heatmapFullscreen}
          heatmapOpen={heatmapOpen}
          onToggleHeatmap={() => setHeatmapOpen((open) => !open)}
          plans={plans.plans}
          planId={plans.planId}
          planHotkeys={planHotkeys}
          onPlanChange={plans.pickPlan}
          heatProfile={heatProfile}
          onHeatProfileChange={period.setHeatProfile}
          heatSpread={productStatusProfile(location?.project_type).heatSpread}
          heatmap={heatmapLoad}
          loads={loads}
          shown={shown}
          comparison={comparison}
          noise={noise}
          selection={selection}
          sensorSwitch={sensorSwitch}
          sensorHistory={data.sensorHistory}
          // Not while the period itself already reaches as far back - nor
          // for all devices (it is one device's).
          offerSensorHistory={
            isStaff && days < SENSOR_HISTORY_DAYS && layout == null
          }
          alarmThreshold={alarmThreshold}
          sensorThresholds={sensorThresholds}
          frameTime={frameTime}
          onFrameTimeChange={setFrameTime}
          onChartZoom={setChartZoom}
          profileRange={profileRange}
          onProfileRangeChange={setProfileRange}
          onDeviceChange={showDevice}
          allDevices={device.allDevices}
          onAllDevicesChange={showAllDevices}
          sensorNaming={data.sensorNaming}
          onNoiseChanged={invalidateHeatmap}
        />
      )}
      {eventModal.modal}
    </div>
  );
};

export default AnalysePanel;
