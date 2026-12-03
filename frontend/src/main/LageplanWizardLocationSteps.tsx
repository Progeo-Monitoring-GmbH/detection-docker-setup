import { useState } from 'react';
import type { AuthContextType } from '../../hooks/CoreAuthProvider';
import { isSmartexMxVaProject, planVisualization } from './projectType';
import { LageplanWizardDialogs } from './LageplanWizardComponents';
import { LageplanPlansStep } from './LageplanWizardSetupSteps';
import DeviceInputsStep from './DeviceInputsStep';
import {
  LageplanManualSensorPlacement,
  LageplanPointsStep,
} from './LageplanWizardPointSteps';
import {
  LageplanAlignStep,
  LageplanAutoRepairStep,
  LageplanDmTransferStep,
  LageplanHeatLimitsStep,
  LageplanMxVaRepairStep,
  LageplanKlemmlisteStep,
} from './LageplanWizardPlanSteps';
import {
  type LageplanWizardState,
  useWizardDerived,
} from './useLageplanWizardState';
import {
  useCanvasEdits,
  usePlanActions,
  usePointActions,
} from './useLageplanWizardActions';
import LageplanAutoRepair from './LageplanAutoRepair';
import type { MeasurePoint, WizardLocation } from './lageplanWizardUtils';

/** The location's highest sensor number (0 without points). */
const highestOrder = (points: MeasurePoint[]) =>
  points.reduce((highest, point) => Math.max(highest, Number(point.sensor_order) || 0), 0);

type LageplanWizardLocationStepsProps = {
  auth: AuthContextType;
  state: LageplanWizardState;
  /** The selected location - this component only exists while there is one. */
  locationId: number;
  selectedLocation: WizardLocation | null;
  canEditDevices: boolean;
  canEditLocation: boolean;
  /** Step 6 (heat limitations): staff and superusers, like the backend. */
  staff: boolean;
};

/**
 * Steps 2 ff. of the Lageplan wizard (plans, points, alignment, repair, heat
 * limitations, Klemmliste, device inputs) and their dialogs. Mounted - and
 * its code loaded (lazy, LageplanWizardView) - only once a location is
 * selected: without one none of them has anything to show or fetch.
 */
const LageplanWizardLocationSteps = ({
  auth,
  state,
  locationId,
  selectedLocation,
  canEditDevices,
  canEditLocation,
  staff,
}: LageplanWizardLocationStepsProps) => {
  const { selectedPlanId, lageplans, measurePoints } = state;
  const derived = useWizardDerived(state);
  const { selectedPlan, sourceMeta, planPoints, planSensors } = derived;
  const plans = usePlanActions(state);
  const { onDiscardCut, ...canvasEdits } = useCanvasEdits(
    state,
    derived,
    plans.updatePlan,
  );
  const points = usePointActions(state, derived);
  const hasPlanImage = Boolean(sourceMeta?.imageUrl);
  const lineSensors = planVisualization(selectedLocation?.project_type) === 'lines';
  const mxVa = isSmartexMxVaProject(selectedLocation?.project_type);
  // Auto-Repair under review: the canvas shows the points on their new marks.
  const [autoRepairPoints, setAutoRepairPoints] = useState<MeasurePoint[] | null>(null);

  return (
    <>
      <LageplanPlansStep
        locationId={locationId}
        hasImage={hasPlanImage}
        plans={lageplans}
        selectedPlan={selectedPlan}
        selectedPlanId={selectedPlanId}
        isProcessing={state.isProcessing}
        addingPlan={state.addingPlan}
        onAddingPlanChange={state.setAddingPlan}
        onSelectPlan={plans.selectPlan}
        onMovePlan={plans.movePlan}
        pointsOnPlan={derived.pointsOnPlan}
        onRenamePlan={plans.startRename}
        onRemovePlan={plans.confirmRemove}
        onSourceUpload={plans.handleSourceUpload}
      />
      <LageplanPointsStep
        measurePoints={measurePoints}
        placementDirty={state.placementDirty}
        isProcessing={state.isProcessing}
        pointSource={state.pointSource}
        onPointSourceChange={state.setPointSource}
        importPayload={derived.importPayload}
        onCadUpload={points.handleCadUpload}
        onJsonUpload={points.handleJsonUpload}
        manualSensors={
          <LageplanManualSensorPlacement
            devices={state.devices}
            placedSensors={state.placedSensors}
            selectedPlanId={selectedPlanId}
            activeDeviceId={state.activeDeviceId}
            activeDevice={derived.activeDevice}
            planSensors={planSensors}
            placementDirty={state.placementDirty}
            isProcessing={state.isProcessing}
            replacedPointCount={derived.replacedPointCount}
            hasPlanImage={hasPlanImage}
            planNameOf={derived.planNameOf}
            belongsTo={derived.belongsTo}
            onActiveDeviceChange={state.setActiveDeviceId}
            onRemoveActiveSensor={points.removeActiveSensor}
            onDiscardPlacement={points.discardPlacement}
            onSaveManualSensors={points.handleSaveManualSensors}
          />
        }
        plans={lageplans}
        selectedPlanId={selectedPlanId}
        cadPayload={state.cadPayload}
        planNameOf={derived.planNameOf}
        pointsOnPlan={derived.pointsOnPlan}
        importReplaces={derived.importReplaces}
        onClear={points.confirmClear}
      />
      <LageplanAlignStep
        sourceMeta={sourceMeta}
        locationId={locationId}
        planId={selectedPlanId}
        lineSensors={lineSensors}
        planPoints={autoRepairPoints ?? planPoints}
        planSensors={planSensors}
        deviceLabels={derived.deviceLabels}
        devicePairStarts={derived.devicePairStarts}
        canEdit={canEditLocation}
        edits={{
          onSaveSliders: plans.handleSaveSliders,
          onSaveScale: plans.handleSaveScale,
          ...canvasEdits,
        }}
        cutPoints={state.cutPoints}
        onDiscardCut={onDiscardCut}
        placement={points.canvasPlacement}
      />
      {/* Step 5 by product: the Auto-Repair for point sensors, the
          dm-Transfer for smartex dm (its sensors are bands, step 5 finds their ends),
          the mx-va Auto-Repair (its sensors in the measuring fields of the plan PDF). */}
      {mxVa ? (
        <LageplanMxVaRepairStep
          locationId={locationId}
          plan={selectedPlan}
          canEdit={canEditDevices}
          onStored={state.reload}
        />
      ) : lineSensors ? (
        <LageplanDmTransferStep
          locationId={locationId}
          planId={selectedPlanId}
          plan={selectedPlan}
          planPoints={planPoints}
          canEdit={canEditDevices}
          onStored={state.reload}
        />
      ) : (
        <LageplanAutoRepairStep number={5} hasPlanImage={hasPlanImage}>
          <LageplanAutoRepair
            key={selectedPlanId ?? 'none'}
            locationId={locationId}
            planId={selectedPlanId}
            planUrl={selectedPlan?.url}
            planPoints={planPoints}
            highestOrder={highestOrder(measurePoints)}
            canEdit={canEditDevices}
            onPreview={setAutoRepairPoints}
            onStored={state.reload}
          />
        </LageplanAutoRepairStep>
      )}
      {staff && (
        <LageplanHeatLimitsStep
          plan={selectedPlan}
          plans={lageplans}
          points={derived.heatPoints}
          editable={staff}
          onChange={plans.setHeatLimitations}
        />
      )}
      <LageplanKlemmlisteStep
        auth={auth}
        locationId={locationId}
        devices={state.devices}
        staff={staff}
        onNamesApplied={state.reload}
      />
      {/* Last: which sensor each device input measures - decided once the
          points, the plan and the Klemmliste are in (a Klemmliste fills it). */}
      <DeviceInputsStep
        locationId={locationId}
        // A reload (import, Klemmliste) can change the inputs too.
        reloadKey={state.reloadKey}
        onSaved={state.reload}
      />

      <LageplanWizardDialogs
        confirmAction={state.confirmAction}
        renaming={state.renaming}
        measurePointCount={measurePoints.length}
        isProcessing={state.isProcessing}
        pointsOnPlan={derived.pointsOnPlan}
        onConfirmActionChange={state.setConfirmAction}
        onDeletePlan={plans.deletePlan}
        onClearMeasurePoints={points.clearMeasurePoints}
        onRenamingChange={state.setRenaming}
        onRenamePlan={plans.renamePlan}
      />
    </>
  );
};

export default LageplanWizardLocationSteps;
