import { useEffect, useRef } from 'react';
import type {
  HeatProfile,
  HeatSpread,
} from '../components/device/sensorHeatmapTypes';
import type { SensorNaming } from '../components/device/sensorNaming';
import { toggledSensor } from '../components/device/MeasurementSamplesCompareChart.tsx';
import MeasurementComparePlot from '../components/device/MeasurementComparePlot';
import type { useFullscreen } from '../components/ui/kit/Fullscreen';
import AnalyseHeatmapCard from './AnalyseHeatmapCard';
import AnalyseMeasurementsCard from './AnalyseMeasurementsCard';
import AnalyseNoisePanel from './AnalyseNoisePanel';
import MarkMeasureEventButton from './MarkMeasureEventButton';
import { sensorNumbersOf } from './analyseSelection';
import type { ProfileRange } from './NoiseProfilePanel';
import { TIME_RANGE_DAYS, type TimeRange } from './timeRanges';
import type useAnalyseCompare from './useAnalyseCompare';
import type useAnalyseShown from './useAnalyseShown';
import type {
  useAnalyseHeatmap,
  useAnalyseMeasurements,
  useSensorHistory,
} from './useAnalyseLoads';
import type { NoiseProfileState } from './useNoiseProfileState';
import type useSensorSelection from './useSensorSelection';
import type useSensorSwitch from './useSensorSwitch';
import { planSwitcherOf } from './useAnalysePlans';
import type { ChangeLine } from './settingChanges';

type AnalyseDeviceSectionProps = {
  locationId: number;
  projectId: number | null | undefined;
  isStaff: boolean;
  canSwitchSensors: boolean;
  offerNoiseProfiles: boolean;
  range: TimeRange;
  /** The heatmap on the whole screen (phones: the only way to read it). */
  heatmapFullscreen: ReturnType<typeof useFullscreen>;
  heatmapOpen: boolean;
  onToggleHeatmap: () => void;
  plans: readonly { id: number; name?: string | null }[];
  planId: number | null;
  planHotkeys: boolean;
  onPlanChange: (id: number) => void;
  heatProfile: HeatProfile;
  onHeatProfileChange: (profile: HeatProfile) => void;
  /** The product's heat spread (projectType.ts) - smartex® dm: the glow. */
  heatSpread: HeatSpread;
  /** The product: v2 heatmap or not (heatmapVersion.ts). */
  projectType: number | null;
  heatmap: ReturnType<typeof useAnalyseHeatmap>;
  loads: ReturnType<typeof useAnalyseMeasurements>;
  shown: ReturnType<typeof useAnalyseShown>;
  comparison: ReturnType<typeof useAnalyseCompare>;
  noise: NoiseProfileState;
  selection: ReturnType<typeof useSensorSelection>;
  /** The sensors of the measure event hovered on the frame slider - pointed out on the plan. */
  eventSensors?: number[] | null;
  /** The same sensors as pairs of the shown device - on the measurement plots. */
  eventPairs?: number[] | null;
  sensorSwitch: ReturnType<typeof useSensorSwitch>;
  sensorHistory: ReturnType<typeof useSensorHistory>;
  offerSensorHistory: boolean;
  alarmThreshold: number | null;
  sensorThresholds: Map<number, number>;
  frameTime: number | null;
  onFrameTimeChange: (time: number | null) => void;
  onChartZoom: (zoom: { from: number; to: number } | null) => void;
  profileRange: ProfileRange | null;
  onProfileRangeChange: (range: ProfileRange | null) => void;
  onDeviceChange: (id: number) => void;
  /** Every device's measurements at once (analyseDevices.ts). */
  allDevices: boolean;
  onAllDevicesChange: (all: boolean) => void;
  /** All devices: the plots name a sensor by its device. */
  sensorNaming: SensorNaming | null;
  /** A profile or threshold changed: the heatmap loads again. */
  onNoiseChanged: () => void;
  /** Threshold / pull resistance changes: lines on the lowest measurement plot. */
  changeLines?: readonly ChangeLine[];
};

/** The location heatmap - with the selection, the frame time and the plan switcher. */
const SectionHeatmap = ({
  locationId,
  planId,
  isStaff,
  heatmapFullscreen,
  heatmap,
  heatmapOpen,
  onToggleHeatmap,
  comparison,
  shown,
  plans,
  planHotkeys,
  onPlanChange,
  selection,
  eventSensors,
  frameTime,
  onFrameTimeChange,
  heatProfile,
  onHeatProfileChange,
  heatSpread,
  projectType,
  range,
}: AnalyseDeviceSectionProps) => (
  <AnalyseHeatmapCard
    locationId={locationId}
    planId={planId}
    isStaff={isStaff}
    state={heatmapFullscreen}
    heatmapLoading={heatmap.heatmapLoading}
    heatmapOpen={heatmapOpen}
    onToggleOpen={onToggleHeatmap}
    compare={comparison.compare != null}
    compareLabel={comparison.compareLabel}
    shownHeatmap={shown.shownHeatmap}
    changeHeatmap={comparison.changeHeatmap}
    switchingPlan={shown.switchingPlan}
    planSwitcher={planSwitcherOf(plans, planId, planHotkeys, onPlanChange)}
    selectedPositions={selection.selectedPositions}
    focusedPosition={selection.focusedPosition}
    highlightedPositions={eventSensors ?? null}
    onAreaSelect={selection.selectPlanArea}
    onSensorClick={selection.selectPlanSensor}
    time={frameTime}
    onTimeChange={onFrameTimeChange}
    profile={heatProfile}
    onProfileChange={onHeatProfileChange}
    onPlanChange={onPlanChange}
    heatSpread={heatSpread}
    projectType={projectType}
    rangeDays={TIME_RANGE_DAYS[range]}
  />
);

/** The shown measurements next to the compared period's. */
const SectionComparePlot = ({
  comparison,
  shown,
  selection,
  frameTime,
  alarmThreshold,
  sensorThresholds,
}: AnalyseDeviceSectionProps) => {
  const { sensors, changeSensors } = selection;
  return (
    <MeasurementComparePlot
      rows={shown.shownMeasurements}
      pastRows={comparison.compareRowsShown ?? []}
      time={frameTime}
      offsetMs={comparison.compareOffsetMs}
      label={comparison.compareLabel}
      loading={comparison.compareLoading}
      onClose={() => comparison.setCompareDays(null)}
      selectedSensors={sensors}
      onSensorSelect={(sensor) => changeSensors(toggledSensor(sensors, sensor))}
      threshold={alarmThreshold}
      sensorThresholds={sensorThresholds}
    />
  );
};

/** The staff's Störungsprofil panel of the shown device. */
const SectionNoisePanel = ({
  locationId,
  projectId,
  noise,
  loads,
  heatmap,
  range,
  frameTime,
  profileRange,
  onProfileRangeChange,
  alarmThreshold,
  sensorThresholds,
  onNoiseChanged,
}: AnalyseDeviceSectionProps) => (
  <AnalyseNoisePanel
    locationId={locationId}
    projectId={projectId}
    noise={noise}
    shownDeviceName={loads.shownDeviceName}
    shownDevice={loads.shownDevice}
    measurements={loads.measurements}
    heatmap={heatmap.heatmap}
    range={range}
    frameTime={frameTime}
    profileRange={profileRange}
    onProfileRangeChange={onProfileRangeChange}
    alarmThreshold={alarmThreshold}
    sensorThresholds={sensorThresholds}
    onChanged={onNoiseChanged}
  />
);

/** Staff: the picked span and sensors of one device as a manual measure event. */
const markActionOf = ({
  isStaff,
  allDevices,
  projectId,
  loads,
  profileRange,
  selection,
  heatmap,
}: AnalyseDeviceSectionProps) => {
  const shownDevice = loads.shownDevice;
  const { sensors } = selection;
  // isStaff: staff OR superuser (useAnalyseAccess - staffFlags().isStaffOrSuperuser).
  const markable =
    isStaff && !allDevices && projectId != null && shownDevice != null;
  return (
    markable &&
    projectId != null &&
    shownDevice != null && (
      <MarkMeasureEventButton
        projectId={projectId}
        deviceId={shownDevice}
        deviceName={loads.shownDeviceName}
        range={profileRange}
        pairIndices={sensors}
        sensorNumbers={sensorNumbersOf(
          heatmap.heatmap?.sensor_points ?? [],
          sensors,
          shownDevice,
        )}
      />
    )
  );
};

/** The measurements of the shown device (or all devices) with switching sensors and their history. */
const SectionMeasurements = (props: AnalyseDeviceSectionProps) => {
  const { loads, shown, selection, sensorSwitch, sensorHistory } = props;
  return (
    <AnalyseMeasurementsCard
      devices={loads.devices}
      shownDevice={loads.shownDevice}
      onDeviceChange={props.onDeviceChange}
      allDevices={props.allDevices}
      onAllDevicesChange={props.onAllDevicesChange}
      sensorNaming={props.sensorNaming}
      offlineSpans={loads.offline}
      changeLines={props.changeLines}
      canSwitchSensors={props.canSwitchSensors}
      sensors={selection.sensors}
      highlightedSensors={props.eventPairs ?? null}
      selectedEnabled={sensorSwitch.selectedEnabled}
      selectedDisabled={sensorSwitch.selectedDisabled}
      switchingSensors={sensorSwitch.switchingSensors}
      onRequestDisable={() => sensorSwitch.setConfirmDisable(true)}
      onEnable={() => sensorSwitch.switchSensors(false)}
      measurementTotal={loads.measurementTotal}
      measurements={loads.measurements}
      measurementsLoading={loads.measurementsLoading}
      shownMeasurements={shown.shownMeasurements}
      onChartZoom={props.onChartZoom}
      frameTime={props.frameTime}
      onFrameTimeChange={props.onFrameTimeChange}
      onSensorsChange={selection.changeSensors}
      offerSensorHistory={props.offerSensorHistory}
      shownSensorHistory={shown.shownSensorHistory}
      sensorHistoryLoading={sensorHistory.loading}
      onToggleSensorHistory={sensorHistory.toggle}
      threshold={props.alarmThreshold}
      sensorThresholds={props.sensorThresholds}
      disabledSensors={sensorSwitch.disabledSensors}
      maskLines={props.noise.maskLines}
      offerNoiseProfiles={props.offerNoiseProfiles}
      profileRange={props.profileRange}
      onProfileRangeChange={props.onProfileRangeChange}
      markAction={markActionOf(props)}
    />
  );
};

/**
 * The overview: the heatmap with the measurement charts beside it on wide
 * screens (LocationAnalyseTab.css, .analyse-overview) - below it on narrow
 * ones, and while the heatmap is folded (a folded card is only a header).
 * Plotly follows only the window's size: a fold switches the layout, so the
 * charts measure anew (as DeviceKindTabs does for a tab shown again).
 */
const SectionOverview = (props: AnalyseDeviceSectionProps) => {
  const { heatmapOpen } = props;
  const openBefore = useRef(heatmapOpen);
  useEffect(() => {
    if (openBefore.current !== heatmapOpen) {
      openBefore.current = heatmapOpen;
      window.dispatchEvent(new Event('resize'));
    }
  }, [heatmapOpen]);
  return (
    <div
      className={heatmapOpen ? 'analyse-overview analyse-overview--split' : 'analyse-overview'}
      data-testid="analyse-overview"
    >
      <div className="analyse-overview-heatmap">
        <SectionHeatmap {...props} />
      </div>
      <div className="analyse-overview-charts">
        <SectionMeasurements {...props} />
      </div>
    </div>
  );
};

/**
 * The Analyse page of a sample-measuring object: the overview (the location
 * heatmap with the measurements of the shown device beside it), the
 * comparison with the past and the staff's Störungsprofil panel.
 */
const AnalyseDeviceSection = (props: AnalyseDeviceSectionProps) => (
  <>
    <SectionOverview {...props} />

    {props.comparison.compare && <SectionComparePlot {...props} />}

    {/* A Störungsprofil is one device's - not with all of them. */}
    {props.offerNoiseProfiles && !props.allDevices && (
      <SectionNoisePanel {...props} />
    )}
  </>
);

export default AnalyseDeviceSection;
