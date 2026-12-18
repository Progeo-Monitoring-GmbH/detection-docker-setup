import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import AnalyseActions from './AnalyseActions';
import AnalyseDeviceSection from './AnalyseDeviceSection';
import AnalyseFrameControl from './AnalyseFrameControl';
import AnalyseNoiseBadge from './AnalyseNoiseBadge';
import { sensorNumbersOf } from './analyseSelection';
import MarkPointEvent from './MarkPointEvent';
import { noiseBadgeOf } from './analyseNoiseView';
import { pageKeyHintsOf, pageTipsOf } from './analysePageHelp';
import type { LocationDetail } from './locationTypes';
import type { ProfileRange } from './NoiseProfilePanel';
import { productStatusProfile } from './projectType';
import { changeLines } from './settingChanges';
import type { TimeRange } from './timeRanges';
import type { AnalysePanelState } from './useAnalysePanel';
import { SENSOR_HISTORY_DAYS } from './useAnalyseLoads';
import type { useAnalysePeriod } from './useAnalyseSettings';
import useSettingChanges from './useSettingChanges';

const MOBILE_WIDTH = 860;

const isMobileWidth = () => typeof window !== 'undefined' && window.innerWidth < MOBILE_WIDTH;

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

/** The exports, the archive and switching sensors of the leak data. */
export const AnalysePanelActions = ({ panel }: { panel: AnalysePanelState }) => {
  const { data, archive, sensorSwitch } = panel;
  const { exports, loads } = data;
  return (
    <AnalyseActions
      offerNoiseProfiles={panel.offerNoiseProfiles}
      exportMessage={exports.exportMsg}
      exportingPdf={exports.exportingPdf}
      onExportCsv={exports.exportCsv}
      onExportRawCsv={exports.exportRawCsv}
      onExportPdf={exports.exportPdf}
      onOpenArchive={() => archive.setArchiveDialog({ allDevices: false, archive: true })}
      profileRange={panel.profileRange}
      confirmDisable={sensorSwitch.confirmDisable}
      onConfirmDisableChange={sensorSwitch.setConfirmDisable}
      selectedEnabled={sensorSwitch.selectedEnabled}
      switchingSensors={sensorSwitch.switchingSensors}
      onSwitchSensors={sensorSwitch.switchSensors}
      archiveDialog={archive.archiveDialog}
      onArchiveDialogChange={archive.setArchiveDialog}
      archiveCounts={archive.archiveCounts}
      shownDevice={loads.shownDevice}
      shownDeviceName={loads.shownDeviceName}
      archiving={archive.archiving}
      onApplyArchive={archive.applyArchive}
    />
  );
};

type FrameProps = {
  panel: AnalysePanelState;
  range: TimeRange;
  period: ReturnType<typeof useAnalysePeriod>;
  /** The location's project (for "moment as event"). */
  projectId?: number | null;
};

/**
 * Staff, leak, one device shown: the slider's moment as a manual measure
 * event of that device's selected sensors (MarkPointEvent) - else nothing.
 */
const markPointOf = (panel: AnalysePanelState, projectId: number | null | undefined) => {
  const { data, frames, selection, isStaff, isSmartexIo, device } = panel;
  const { shownDevice, shownDeviceName } = data.loads;
  if (!isStaff || isSmartexIo || device.allDevices || projectId == null || shownDevice == null
      || frames.frameMs == null) {
    return null;
  }
  return (
    <MarkPointEvent
      projectId={projectId}
      deviceId={shownDevice}
      deviceName={shownDeviceName}
      time={frames.frameMs}
      pairIndices={selection.sensors}
      sensorNumbers={sensorNumbersOf(data.heatmapLoad.heatmap?.sensor_points ?? [], selection.sensors, shownDevice)}
    />
  );
};

/** The frame slider with the period's settings, the comparison and the page's help. */
export const AnalysePanelFrame = ({ panel, range, period, projectId }: FrameProps) => {
  const { t } = useTranslation();
  const { data, frames, comparison, offerNoiseProfiles, profileRange, isSmartexIo } = panel;
  const { loads, noise, heatmapLoad, plans } = data;
  const badge = offerNoiseProfiles ? noiseBadgeOf(t, noise.noiseView, noise.activeProfile, noise.testedProfile) : null;
  return (
    <AnalyseFrameControl
      mobile={isMobileWidth()}
      isSmartexIo={isSmartexIo}
      rangeOptions={period.rangeOptions}
      range={range}
      onRangeChange={(value) => {
        period.setSelectedRange(value);
        frames.setFrameTime(null);
      }}
      resolution={period.resolution}
      onResolutionChange={period.setResolution}
      meanWindow={period.meanWindow}
      onMeanWindowChange={period.setMeanWindow}
      offlineSpans={isSmartexIo ? undefined : loads.offline}
      compareOptions={comparison.compareOptions}
      compare={comparison.compare}
      onCompareChange={comparison.setCompareDays}
      loading={heatmapLoad.heatmapLoading || loads.measurementsLoading}
      hasLoadedData={Boolean(heatmapLoad.heatmap || loads.measurements.length > 0)}
      frameSeconds={frames.frameSeconds}
      frameIndex={frames.frameIndex}
      onTimeChange={frames.setFrameTime}
      events={panel.eventModal.events}
      chartZoom={panel.chartZoom}
      {...frameNoiseProps(offerNoiseProfiles, badge, profileRange, panel.setProfileRange)}
      markPoint={markPointOf(panel, projectId)}
      keyHints={pageKeyHintsOf(t, {
        planHotkeys: panel.planHotkeys,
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
  );
};

type DevicesProps = {
  panel: AnalysePanelState;
  location: LocationDetail | null;
  locationId: number;
  range: TimeRange;
  period: ReturnType<typeof useAnalysePeriod>;
};

/** The leak heatmap and the measurements of the location's devices. */
export const AnalysePanelDevices = ({ panel, location, locationId, range, period }: DevicesProps) => {
  const { t } = useTranslation();
  const { data, frames, isStaff, device } = panel;
  const { plans, loads, heatmapLoad } = data;
  // The threshold's changes and the shown device's pull resistance ones -
  // every device's with all of them.
  const changes = useSettingChanges(locationId, { deviceId: device.allDevices ? null : loads.shownDevice });
  const lines = useMemo(() => changeLines(changes, t), [changes, t]);
  // The alarm thresholds on the first measurement plot: the location's (the
  // shown device's sensors' own ones: sensorThresholds).
  const alarmThreshold = heatmapLoad.heatmap?.location?.alarm_threshold ?? location?.alarm_threshold ?? null;
  return (
    <AnalyseDeviceSection
      locationId={locationId}
      projectId={location?.project_id}
      isStaff={isStaff}
      canSwitchSensors={panel.canSwitchSensors}
      offerNoiseProfiles={panel.offerNoiseProfiles}
      range={range}
      heatmapFullscreen={panel.heatmapFullscreen}
      heatmapOpen={panel.heatmapOpen}
      onToggleHeatmap={panel.toggleHeatmap}
      plans={plans.plans}
      planId={plans.planId}
      planHotkeys={panel.planHotkeys}
      onPlanChange={plans.pickPlan}
      heatProfile={period.heatProfile}
      onHeatProfileChange={period.setHeatProfile}
      heatSpread={productStatusProfile(location?.project_type).heatSpread}
      projectType={location?.project_type ?? null}
      heatmap={heatmapLoad}
      loads={loads}
      shown={data.shown}
      comparison={panel.comparison}
      noise={data.noise}
      selection={panel.selection}
      eventSensors={panel.eventModal.hoveredSensors}
      eventPairs={panel.eventPairs}
      sensorSwitch={panel.sensorSwitch}
      sensorHistory={data.sensorHistory}
      // Not while the period itself already reaches as far back - nor
      // for all devices (it is one device's).
      offerSensorHistory={isStaff && panel.days < SENSOR_HISTORY_DAYS && loads.layout == null}
      alarmThreshold={alarmThreshold}
      sensorThresholds={panel.sensorThresholds}
      frameTime={frames.frameTime}
      onFrameTimeChange={frames.setFrameTime}
      onChartZoom={panel.setChartZoom}
      profileRange={panel.profileRange}
      onProfileRangeChange={panel.setProfileRange}
      onDeviceChange={panel.showDevice}
      allDevices={device.allDevices}
      onAllDevicesChange={panel.showAllDevices}
      sensorNaming={data.sensorNaming}
      onNoiseChanged={data.invalidateHeatmap}
      changeLines={lines}
    />
  );
};
