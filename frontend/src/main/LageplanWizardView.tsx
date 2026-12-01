import { useState } from 'react';
import { useAuth } from '../../hooks/CoreAuthProvider';
import usePermissions from '../../hooks/usePermissions';
import { staffFlags } from './access';
import { isSmartexMxVaProject, planVisualization } from './projectType';
import '../components/ui/kit/kit.css';
import './LageplanWizard.css';
import {
  Notice,
  TargetStepContext,
  LageplanWizardDialogs,
  LageplanWizardHead,
} from './LageplanWizardComponents';
import { LageplanLocationStep, LageplanPlansStep } from './LageplanWizardSetupSteps';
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
  useLageplanWizardState,
  useLocationSelection,
  useMeasurePointsLoad,
  useWizardDerived,
  useWizardLocations,
} from './useLageplanWizardState';
import {
  useCanvasEdits,
  usePlanActions,
  usePointActions,
} from './useLageplanWizardActions';
import { useWizardTargetStep } from './useWizardTargetStep';
import LageplanAutoRepair from './LageplanAutoRepair';
import type { MeasurePoint } from './lageplanWizardUtils';

/** The location's highest sensor number (0 without points). */
const highestOrder = (points: MeasurePoint[]) =>
  points.reduce((highest, point) => Math.max(highest, Number(point.sensor_order) || 0), 0);

// -- the wizard ---------------------------------------------------------------
// Its state and loading: useLageplanWizardState.ts; what the steps store:
// useLageplanWizardActions.ts; the steps: LageplanWizard*Steps.tsx.

const LageplanWizardView = () => {
  const auth = useAuth();
  const { hasPermission, isLoading: permissionsLoading } = usePermissions();
  // Backend: every measure_points endpoint (load + uploads) requires
  // module_devices_edit; storing the alignment (/v1/location/update/)
  // requires module_locations_edit.
  const canEditDevices = hasPermission('module_devices_edit');
  const canEditLocation = hasPermission('module_locations_edit');
  // Step 6 (heat limitations): staff and superusers, like the backend.
  const staff = staffFlags(auth?.user).isStaffOrSuperuser;

  const state = useLageplanWizardState(auth);
  const { selectedLocationId, selectedPlanId, lageplans, measurePoints } =
    state;
  const targetStep = useWizardTargetStep(selectedLocationId);
  const { locations, locationLoading } = useWizardLocations(
    auth,
    state.setError,
  );
  const { selectedLocation, selectLocation } = useLocationSelection(
    locations,
    state,
  );
  useMeasurePointsLoad(state);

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

  if (!permissionsLoading && !canEditDevices) {
    return (
      <div data-testid="page-lageplan-wizard">
        <Notice tone="warning" testId="lageplan-wizard-no-permission">
          You do not have permission to edit measure points.
        </Notice>
      </div>
    );
  }

  return (
    <TargetStepContext.Provider value={targetStep}>
      <div className="lageplan-wizard" data-testid="page-lageplan-wizard">
        <LageplanWizardHead
          isProcessing={state.isProcessing}
          onReset={() => selectLocation(null)}
        />

        {state.error && (
          <Notice tone="danger" testId="lageplan-wizard-error">
            {state.error}
          </Notice>
        )}

        <LageplanLocationStep
          locations={locations}
          selectedLocationId={selectedLocationId}
          selectedLocation={selectedLocation}
          loading={locationLoading}
          onChange={selectLocation}
        />
        <LageplanPlansStep
          locationId={selectedLocationId}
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
          locationId={selectedLocationId}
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
          locationId={selectedLocationId}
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
            locationId={selectedLocationId}
            plan={selectedPlan}
            canEdit={canEditDevices}
            onStored={state.reload}
          />
        ) : lineSensors ? (
          <LageplanDmTransferStep
            locationId={selectedLocationId}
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
              locationId={selectedLocationId}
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
          locationId={selectedLocationId}
          devices={state.devices}
          staff={staff}
          onNamesApplied={state.reload}
        />
        {/* Last: which sensor each device input measures - decided once the
            points, the plan and the Klemmliste are in (a Klemmliste fills it). */}
        <DeviceInputsStep
          locationId={selectedLocationId}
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
      </div>
    </TargetStepContext.Provider>
  );
};

export default LageplanWizardView;
