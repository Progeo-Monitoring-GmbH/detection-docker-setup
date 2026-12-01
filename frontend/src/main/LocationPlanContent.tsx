import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import FrameSlider from '../components/device/FrameSlider';
import LageplanZoneOverlay from '../components/device/LageplanZoneOverlay';
import SensorHeatmap2D from '../components/device/SensorHeatmap2D';
import SensorListTable from '../components/device/SensorListTable';
import SensorStatusTiles from '../components/device/SensorStatusTiles';
import { childTestId } from '../testIds';
import type { LocationPlanPanelProps } from './locationPlanProps';
import type { LageplanOverlayMode } from '../components/device/LageplanZoneOverlay';
import { isHeatView, type ShownPlan, type usePlanFrame, type usePlanMarks, type useSensorRows } from './useLocationPlan';

/** What LocationPlanPanel computed for its content. */
type PlanContentData = Pick<ShownPlan, 'shownPlan' | 'sensorPoints'> &
  Pick<ReturnType<typeof usePlanMarks>, 'viewHeatmap' | 'zonePoints' | 'shownSuspicions'> &
  ReturnType<typeof useSensorRows> &
  ReturnType<typeof usePlanFrame> & {
    /** "Sensoransicht": a status tile per sensor. */
    asTiles: boolean;
    maxHeight: number;
  };

type PlanContentProps = { view: LocationPlanPanelProps; plan: PlanContentData };

const PlanHint = ({
  children,
  testId,
}: {
  children: ReactNode;
  testId?: string;
}) => (
  <div className="plan-panel-hint" data-testid={testId}>
    {children}
  </div>
);

/** The sensor table under the plan - for the products that have one. */
const PlanSensorTable = ({ view, plan }: PlanContentProps) => {
  const { product, testId = 'plan-panel' } = view;
  if (!product.sensorTable) {
    return null;
  }
  return (
    <div
      className="plan-panel-sensor-table"
      data-testid={childTestId(testId, 'sensor-table')}
    >
      <SensorListTable rows={plan.sensorRows} />
    </div>
  );
};

/** The heat (and smartex® dm's band lines) over the plan, with its own frame slider. */
const HeatPlanView = ({ view, plan }: PlanContentProps) => {
  const {
    testId = 'plan-panel',
    profile = 'diff',
    profileLoading = false,
    focusTime = null,
    focusRevision = 0,
    selectedSensor = null,
    highlightedSensor = null,
    advancedHeat = true,
    highlightedSuspicion = null,
  } = view;
  return (
    <>
      <div
        className="plan-panel-heatmap"
        data-testid={childTestId(testId, 'heatmap')}
      >
        <SensorHeatmap2D
          response={plan.viewHeatmap}
          // Full card width; as tall as the shown area needs, up to maxHeight.
          height={plan.maxHeight}
          hideChrome
          heatSpread={view.product.heatSpread}
          onTimestampChange={plan.setFrameIndex}
          alarms={view.alarmSpans}
          profile={profile}
          onProfileChange={view.onProfileChange}
          profileLoading={profileLoading}
          focusTime={focusTime}
          focusRevision={focusRevision}
          frameToolbar={view.frameToolbar}
          // The clicked sensor: the white "selected" ring (lila marks active ones).
          focusedPosition={selectedSensor}
          highlightedPosition={highlightedSensor}
          onSensorClick={view.onSensorSelect}
          suspicions={plan.shownSuspicions}
          heat={advancedHeat}
          highlightedSuspicion={highlightedSuspicion}
          onSuspicionHover={view.onSuspicionHover}
        />
      </div>
      <PlanSensorTable view={view} plan={plan} />
    </>
  );
};

/** The frame slider of the zone overlay - with module_heatmap_advanced and frames only. */
const ZoneFrameSlider = ({ view, plan }: PlanContentProps) => {
  const { testId = 'plan-panel', advancedHeat = true, highlightedSuspicion = null, heatmap } = view;
  const { frameIndex, frameTotal } = plan;
  if (!advancedHeat || !heatmap || frameTotal <= 0 || frameIndex == null) {
    return null;
  }
  return (
    <div
      className="px-2 py-2"
      data-testid={childTestId(testId, 'frame-slider')}
    >
      <FrameSlider
        id="plan-frame"
        timestamps={heatmap.timestamps}
        index={Math.min(frameIndex, frameTotal - 1)}
        onChange={plan.setFrameIndex}
        alarms={view.alarmSpans}
        highlightedAlarm={highlightedSuspicion}
        onAlarmHover={view.onSuspicionHover}
        toolbar={view.frameToolbar}
      />
    </div>
  );
};

/** Lines, segments or points on the plan (LageplanZoneOverlay). */
const ZonePlanView = ({
  view,
  plan,
  mode,
}: PlanContentProps & { plan: { shownPlan: NonNullable<ShownPlan['shownPlan']> }; mode: LageplanOverlayMode }) => {
  const { selectedSensor = null, highlightedSensor = null, highlightedSuspicion = null } = view;
  return (
    <>
      <ZoneFrameSlider view={view} plan={plan} />
      <LageplanZoneOverlay
        imageUrl={plan.shownPlan.url ?? null}
        points={plan.zonePoints}
        height={plan.maxHeight}
        fitWidth
        mode={mode}
        alignment={plan.shownPlan}
        highlightedPosition={highlightedSensor}
        selectedPosition={selectedSensor}
        onPointClick={view.onSensorSelect}
        suspicions={plan.shownSuspicions}
        highlightedSuspicion={highlightedSuspicion}
      />
      <PlanSensorTable view={view} plan={plan} />
    </>
  );
};

/**
 * The panel's content: why there is no plan, the sensor tiles, the sensor
 * table alone (no measure points), the heat or the zone overlay.
 */
const LocationPlanContent = ({ view, plan }: PlanContentProps) => {
  const { t } = useTranslation();
  const { testId = 'plan-panel' } = view;
  const { shownPlan } = plan;
  if (view.denied) {
    return (
      <PlanHint testId={childTestId(testId, 'denied')}>
        {t('status_no_measurement_access')}
      </PlanHint>
    );
  }
  if (plan.asTiles) {
    return (
      <SensorStatusTiles
        rows={plan.tileRows}
        testId={childTestId(testId, 'tiles')}
      />
    );
  }
  if (!shownPlan) {
    return (
      <PlanHint testId={childTestId(testId, 'no-plan')}>
        {t('status_no_lageplan')}
      </PlanHint>
    );
  }
  if (plan.sensorPoints.length === 0) {
    return <SensorListTable rows={plan.sensorRows} />;
  }
  const { visualization } = view.product;
  if (isHeatView(visualization)) {
    return <HeatPlanView view={view} plan={plan} />;
  }
  return (
    <ZonePlanView
      view={view}
      plan={{ ...plan, shownPlan }}
      // 'tiles' never gets here (asTiles above) - points keeps the type whole.
      mode={visualization === 'tiles' ? 'points' : visualization}
    />
  );
};

export default LocationPlanContent;
