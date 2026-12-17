import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AlarmSpan } from '../components/device/FrameSlider';
import type { HeatmapStep } from '../components/device/heatmapSteps';
import PillSelect from '../components/ui/kit/PillSelect';
import ComputedSuspicionPanel, {
  SuspicionModeSwitch,
} from './ComputedSuspicionPanel';
import LocationPlanPanel from './LocationPlanPanel';
import { planFromParams } from './planParam';
import type { ProductStatusProfile } from './projectType';
import type { useStatusHistory } from './useStatusHistory';
import type { useSensorLabels } from './useStatusSensors';
import { useStatusAccess } from './useStatusAccess';
import type { useStatusSuspicions } from './useStatusSuspicions';
import type { useStatusViewSettings } from './useStatusViewSettings';
import VerdachtsstellenPanel from './VerdachtsstellenPanel';
import './LocationStatusView.css';

type Settings = ReturnType<typeof useStatusViewSettings>;
type Shown = ReturnType<typeof useStatusHistory>;
type Suspicions = ReturnType<typeof useStatusSuspicions>;
type Sensors = ReturnType<typeof useSensorLabels>;

/** The plan's step - only for a period with more than one step to pick. */
const StepSelect = ({
  options,
  value,
  onChange,
}: {
  options: HeatmapStep[];
  value: number;
  onChange: (step: number) => void;
}) => {
  const { t } = useTranslation();
  return (
    <PillSelect
      testId="status-step"
      label={t('heatmap_step_label')}
      title={t('heatmap_step_hint')}
      options={options.map((step) => ({
        value: String(step.seconds),
        label: t(`heatmap_step_${step.key}`),
      }))}
      value={String(value)}
      onChange={(picked) => onChange(Number(picked))}
    />
  );
};

/** Beside the plan: the computed suspicion points, or one Verdachtsstelle
 * per sensor (staff can switch in the panel's header). */
const SuspicionColumn = ({
  suspicions: {
    suspicionMode,
    setSuspicionMode,
    computed,
    alarmClusters: clusters,
  },
  sensors,
  isStaff,
  demo,
  keepResolved,
  onSensorHover,
  onShowMoment,
  onPlanSelect,
  highlightedId,
  onHover,
}: {
  suspicions: Suspicions;
  sensors: Sensors;
  isStaff: boolean;
  demo: boolean;
  /** Resolved Verdachtsstellen stay listed (ProductStatusProfile.keepsResolved). */
  keepResolved: boolean;
  onSensorHover: (sensorId: number | null) => void;
  onShowMoment: (iso: string, plan?: number | null) => void;
  /** A computed point picked: the plan to its Lageplan. */
  onPlanSelect: (plan: number) => void;
  /** The Verdachtsstelle pointed out (lane / marker) - and its hover. */
  highlightedId: string | null;
  onHover: (id: string | null) => void;
}) => {
  // In the panel's header - a row of its own pushed the panel below the plan's top.
  const suspicionSwitch = isStaff ? (
    <SuspicionModeSwitch mode={suspicionMode} onChange={setSuspicionMode} />
  ) : undefined;

  return suspicionMode === 'computed' ? (
    <ComputedSuspicionPanel
      points={computed.points}
      loading={computed.loading}
      denied={computed.denied}
      sensorLabel={sensors.sensorLabel}
      acknowledging={computed.acknowledging}
      onAcknowledge={computed.acknowledge}
      readOnly={demo}
      headerActions={suspicionSwitch}
      onSensorHover={onSensorHover}
      onShowMoment={onShowMoment}
      onPlanSelect={onPlanSelect}
      highlightedId={highlightedId}
      onPointHover={onHover}
    />
  ) : (
    <VerdachtsstellenPanel
      clusters={clusters.clusters}
      denied={clusters.denied}
      sensorLabel={sensors.sensorLabel}
      metersOf={sensors.metersOf}
      disabledOf={sensors.disabledOf}
      acknowledging={clusters.acknowledging}
      onAcknowledge={clusters.acknowledge}
      readOnly={demo}
      keepResolved={keepResolved}
      headerActions={suspicionSwitch}
      onShowMoment={onShowMoment}
      highlightedId={highlightedId}
      onClusterHover={onHover}
    />
  );
};

/** The roof view: the plan (heatmap, frames, sensor table) and beside it the
 * Verdachtsstellen. */
const LocationStatusRoof = ({
  settings,
  shown,
  suspicions,
  sensors,
  alarmSpans,
  product,
  threshold,
  isLatest,
  isStaff,
  demo,
  onFrameTimeChange,
  onShowMoment,
}: {
  settings: Settings;
  shown: Shown;
  suspicions: Suspicions;
  sensors: Sensors;
  alarmSpans: AlarmSpan[];
  product: ProductStatusProfile;
  threshold: number | null;
  isLatest: boolean;
  isStaff: boolean;
  demo: boolean;
  onFrameTimeChange: (ms: number | null) => void;
  onShowMoment: (iso: string, plan?: number | null) => void;
}) => {
  const { canSeeHeatmaps, canSeeSuspicionPanel } = useStatusAccess(demo);
  // The Verdachtsstelle hovered - its lane on the slider, its marker and its
  // panel entry get a highlight border, wherever it is hovered.
  const [hoveredSuspicion, setHoveredSuspicion] = useState<string | null>(null);
  return (
    <div className="status-columns" data-testid="status-roof">
      <div className="status-column-plan">
        <LocationPlanPanel
          preferredPlanId={planFromParams(settings.searchParams)}
          heatmap={shown.heatmap}
          product={product}
          threshold={threshold}
          denied={shown.denied}
          alarmSpans={alarmSpans}
          profileHeatmap={shown.profileHeatmap}
          profile={settings.heatProfile}
          onProfileChange={settings.setHeatProfile}
          profileLoading={shown.profileLoading}
          focusTime={settings.jump?.at ?? settings.focusAt}
          focusRevision={settings.jump?.revision ?? 0}
          focusPlanId={settings.planJump.plan}
          focusPlanRevision={settings.planJump.revision}
          // The step only matters for the animation: beside its start.
          frameToolbar={
            !isLatest &&
            shown.stepOptions.length > 1 && (
              <StepSelect
                options={shown.stepOptions}
                value={shown.heatmapStep}
                onChange={settings.setPickedStep}
              />
            )
          }
          selectedSensor={settings.selectedSensor}
          onSensorSelect={settings.toggleSensor}
          suspicions={suspicions.suspicionMarkers}
          advancedHeat={canSeeHeatmaps}
          highlightedSuspicion={hoveredSuspicion}
          onSuspicionHover={setHoveredSuspicion}
          highlightedSensor={settings.hoveredSensor}
          onFrameTimeChange={onFrameTimeChange}
        />
      </div>
      {/* module_status_sus_leaks_enabled - without it the plan takes the row. */}
      {canSeeSuspicionPanel && (
        <div className="status-column-side">
          <SuspicionColumn
            suspicions={suspicions}
            sensors={sensors}
            isStaff={isStaff}
            demo={demo}
            keepResolved={product.keepsResolved}
            onSensorHover={settings.setHoveredSensor}
            onShowMoment={onShowMoment}
            onPlanSelect={settings.showPlan}
            highlightedId={hoveredSuspicion}
            onHover={setHoveredSuspicion}
          />
        </div>
      )}
    </div>
  );
};

export default LocationStatusRoof;
