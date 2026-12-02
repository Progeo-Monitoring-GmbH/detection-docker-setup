/**
 * What the Lageplan wizard's steps do (LageplanWizardView.tsx): manage the
 * plans, edit them on the canvas, import and place measure points - each
 * stored on the server, then shown.
 */
import { enqueueSnackbar } from 'notistack';
import type { HeatLimitation } from '../components/device/sensorHeatmapTypes';
import {
  type ImportedCad,
  placedFromPoints,
  type WizardLageplan,
} from './lageplanWizardUtils';
import {
  answerPoints,
  imageEditedMessage,
  jsonImportMessage,
  mergedPoints,
  pointsById,
  removedPointIds,
  rotatedSensors,
  rotationOf,
  withCutPoints,
} from './lageplanWizardLogic';
import {
  alignmentSaver,
  planMover,
  planRemover,
  planRenamer,
  planUpdater,
  type PlanUpdater,
  scaleSaver,
  sourceUploadHandler,
} from './lageplanPlanActions';
import { useManualPlacement } from './useLageplanManualPlacement';
import {
  type LageplanWizardDerived,
  type LageplanWizardState,
  toastSaved,
} from './useLageplanWizardState';

/** Steps 2 and 4: picking, uploading, renaming, ordering and removing
 * Lageplans, and storing a plan's alignment and scale. */
export const usePlanActions = (state: LageplanWizardState) => {
  const updatePlan = planUpdater(state);

  const selectPlan = (planId: number) => {
    state.setSelectedPlanId(planId);
    state.setActiveDeviceId(null);
    state.setAddingPlan(false);
  };

  return {
    updatePlan,
    selectPlan,
    startRename: (plan: WizardLageplan) =>
      state.setRenaming({ plan, name: plan.name ?? '' }),
    confirmRemove: (plan: WizardLageplan) =>
      state.setConfirmAction({ kind: 'plan', plan }),
    setHeatLimitations: (planId: number, areas: HeatLimitation[]) =>
      updatePlan(planId, { heat_limitations: areas }),
    handleSourceUpload: sourceUploadHandler(state, selectPlan),
    handleSaveSliders: alignmentSaver(state, updatePlan),
    handleSaveScale: scaleSaver(state, updatePlan),
    deletePlan: planRemover(state),
    renamePlan: planRenamer(state, updatePlan),
    movePlan: planMover(state),
  };
};

// Step 4 cleared, cropped or rotated the plan image
// (measure_points/edit_lageplan): the stored plan - a new file, for a crop
// or rotation also the moved alignment, reference point and heat
// limitations; a rotation also turned the plan's measure points.
const imageEditHandler =
  (
    state: LageplanWizardState,
    derived: LageplanWizardDerived,
    updatePlan: PlanUpdater,
  ) =>
  (response: Record<string, unknown>) => {
    const plan = response?.lageplan as WizardLageplan | undefined;
    if (plan?.id) {
      updatePlan(plan.id, plan);
    }
    const rotation = rotationOf(response);
    if (!rotation) {
      toastSaved(imageEditedMessage(response));
      return;
    }
    const turned = answerPoints(response);
    const merged = mergedPoints(state.measurePoints, pointsById(turned));
    state.setMeasurePoints(merged);
    if (!state.placementDirty) {
      state.setPlacedSensors(placedFromPoints(merged, state.devices));
    } else if (plan?.id) {
      // Not stored yet - turned here like the stored ones.
      state.setPlacedSensors((current) =>
        rotatedSensors(
          current,
          (sensor) => derived.belongsTo(sensor.lageplanId, plan.id),
          plan.flip_y ?? true,
          rotation.clockwise,
        ),
      );
    }
    toastSaved(
      `Lageplan rotated and saved - ${turned.length} measure point(s) turned with it.`,
    );
  };

// Step 4 inserted the cut points (I + click) or aligned a group (L) -
// measure_points/place answers with the moved points, now on this plan.
const pointsPlacedHandler =
  (state: LageplanWizardState, derived: LageplanWizardDerived) =>
  (response: Record<string, unknown>, action: 'insert' | 'align') => {
    const moved = answerPoints(response);
    const byId = pointsById(moved);
    state.setMeasurePoints((current) => mergedPoints(current, byId));
    state.setCutPoints((current) =>
      current.filter((point) => !byId.has(Number(point.id))),
    );
    toastSaved(
      action === 'insert'
        ? `${moved.length} measure point(s) inserted on “${derived.planNameOf(state.selectedPlanId)}” and saved.`
        : `${moved.length} measure point(s) aligned and saved.`,
    );
  };

/** Step 4's edits on the canvas: the plan image cleared, cropped or rotated,
 * points removed, cut out, inserted or aligned. */
export const useCanvasEdits = (
  state: LageplanWizardState,
  derived: LageplanWizardDerived,
  updatePlan: PlanUpdater,
) => {
  const { measurePoints, placementDirty, devices } = state;

  // Step 4 removed measure points (D + drag, measure_points/remove): they
  // leave the list; the rest keep their sensor_order.
  const handlePointsRemoved = (response: Record<string, unknown>) => {
    const removed = removedPointIds(response);
    const remaining = measurePoints.filter(
      (point) => !removed.has(Number(point.id)),
    );
    state.setMeasurePoints(remaining);
    if (!placementDirty) {
      state.setPlacedSensors(placedFromPoints(remaining, devices));
    }
    toastSaved(`${removed.size} measure point(s) removed.`);
  };

  // Step 4 cut points out (O + drag): kept here, on every plan, until inserted.
  const handleCut = (points: Array<Record<string, unknown>>) => {
    state.setCutPoints((current) => withCutPoints(current, points));
    enqueueSnackbar(
      `${points.length} measure point(s) cut out - hold I and click on a plan to insert them.`,
      { variant: 'info', preventDuplicate: true },
    );
  };

  // Step 4 "Repair order" - measure_points/reorder answers with the points
  // whose dot changed (they keep their number and name, the dots moved).
  const handlePointsReordered = (response: Record<string, unknown>) => {
    const moved = answerPoints(response);
    state.setMeasurePoints((current) =>
      mergedPoints(current, pointsById(moved)),
    );
    toastSaved(
      `New order saved - ${moved.length} measure point(s) renumbered.`,
    );
  };

  return {
    onDiscardCut: () => state.setCutPoints([]),
    onImageEdited: imageEditHandler(state, derived, updatePlan),
    onPointsRemoved: handlePointsRemoved,
    onCut: handleCut,
    onPointsPlaced: pointsPlacedHandler(state, derived),
    onPointsReordered: handlePointsReordered,
  };
};

/** Step 3: importing the points (CAD/JSON/TXT), placing sensors by hand,
 * clearing every point of the location. */
export const usePointActions = (
  state: LageplanWizardState,
  derived: LageplanWizardDerived,
) => {
  const { selectedLocationId, setError } = state;

  const handleJsonUpload = (response?: Record<string, unknown>) => {
    // The JSON import answers with the uploaded file, not the stored points.
    setError('');
    state.reload();
    toastSaved(jsonImportMessage(response));
  };

  // DWG/DXF and TXT both go through upload_cad, which returns the stored points.
  const handleCadUpload = (response: Record<string, unknown>) => {
    const valid = response as ImportedCad;
    if (!valid || !Array.isArray(valid.points)) {
      setError('The CAD upload did not return valid measure points.');
      return;
    }

    state.setCadPayload(valid);
    state.showStoredPoints(valid.points);
    setError('');
    toastSaved(`${valid.points.length} measure point(s) imported and saved.`);
  };

  // Removes every measure point of the location (an empty replace).
  const clearMeasurePoints = () => {
    if (selectedLocationId === null) {
      return;
    }
    void state.post(
      '/v1/status/measure_points/',
      { location_id: selectedLocationId, points: [] },
      () => {
        state.setConfirmAction(null);
        state.setMeasurePoints([]);
        state.setPlacedSensors([]);
        state.setActiveDeviceId(null);
        state.setPlacementDirty(false);
        state.setCadPayload(null);
        state.setIsProcessing(false);
        toastSaved('All measure points of the location removed.');
      },
      'Could not clear the measure points',
      () => state.setConfirmAction(null),
    );
  };

  return {
    handleJsonUpload,
    handleCadUpload,
    confirmClear: () => state.setConfirmAction({ kind: 'points' }),
    clearMeasurePoints,
    ...useManualPlacement(state, derived),
  };
};
