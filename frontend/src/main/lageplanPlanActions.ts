/**
 * The Lageplan wizard's plan actions (steps 2 and 4), one factory each: they
 * take the wizard state and return the handler usePlanActions
 * (useLageplanWizardActions.ts) hands to the steps.
 */
import type { PlanScaleValues } from '../components/ui/ImageCanvasStage.tsx';
import {
  type MeasurePoint,
  planLabel,
  type WizardLageplan,
} from './lageplanWizardUtils';
import {
  type DmImport,
  type MxImport,
  plansWithUpload,
  pointsTiedTo,
  scaleSavedMessage,
  sensorsTiedTo,
  swappedPlans,
  uploadMessage,
} from './lageplanWizardLogic';
import { type LageplanWizardState, toastSaved } from './useLageplanWizardState';

type AlignmentValues = {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  flipY: boolean;
};

export type PlanUpdater = (
  planId: number,
  values: Partial<WizardLageplan>,
) => void;

export const planUpdater =
  (state: LageplanWizardState): PlanUpdater =>
  (planId, values) =>
    state.setLageplans((current) =>
      current.map((plan) =>
        plan.id === planId ? { ...plan, ...values } : plan,
      ),
    );

// RedDropbox (instantFileUpload) passes the upload response, which carries
// the stored Lageplan - see StatusViewSet.upload_measure_points_from_png.
// The new plan is active and the newest, so it heads the list.
export const sourceUploadHandler =
  (state: LageplanWizardState, selectPlan: (planId: number) => void) =>
  (response: Record<string, unknown>) => {
    const plan = response?.lageplan as WizardLageplan | undefined;
    if (!plan?.id) {
      state.setError(
        'The upload response did not contain the stored Lageplan.',
      );
      return;
    }

    state.setError('');
    state.setLageplans((current) => plansWithUpload(current, plan));
    selectPlan(plan.id);
    // A smartex dm plan PDF: its "dm NNN" bands became the measure points
    // (backend helper/dm_plan_import.py); an mx-va one: its "mx NN" sensors
    // and their fields (helper/mx_va_plan.py) - shown on the new plan right away.
    const dmImport = response?.dm_import as DmImport | undefined;
    const mxImport = response?.mx_import as MxImport | undefined;
    if (
      (dmImport?.state === 'applied' || mxImport?.state === 'applied') &&
      Array.isArray(response.points)
    ) {
      state.showStoredPoints(response.points as MeasurePoint[]);
    }
    toastSaved(uploadMessage(planLabel(plan), dmImport, mxImport));
  };

export const alignmentSaver =
  (state: LageplanWizardState, updatePlan: PlanUpdater) =>
  async (values: AlignmentValues) => {
    const { selectedLocationId, selectedPlanId } = state;
    if (selectedLocationId === null || selectedPlanId === null) {
      state.setError(
        'Select a location and a Lageplan before storing the alignment.',
      );
      return;
    }

    const planId = selectedPlanId;
    const alignment = {
      offset_x: values.offsetX,
      offset_y: values.offsetY,
      scale_x: values.scaleX,
      scale_y: values.scaleY,
      flip_y: values.flipY,
    };
    await state.post(
      '/v1/location/update/',
      { location_id: selectedLocationId, lageplan_id: planId, ...alignment },
      () => {
        updatePlan(planId, alignment);
        state.setIsProcessing(false);
        toastSaved('Alignment saved.');
      },
      'Could not store alignment',
    );
  };

// Metric scale of the picked Lageplan (reference point + meters per pixel).
export const scaleSaver =
  (state: LageplanWizardState, updatePlan: PlanUpdater) =>
  async (values: PlanScaleValues) => {
    const { selectedLocationId, selectedPlanId } = state;
    if (selectedLocationId === null || selectedPlanId === null) {
      state.setError(
        'Select a location and a Lageplan before storing the scale.',
      );
      return;
    }

    const planId = selectedPlanId;
    await state.post(
      '/v1/location/update_scale/',
      { location_id: selectedLocationId, lageplan_id: planId, ...values },
      (response) => {
        const stored = response?.data ?? {};
        updatePlan(planId, {
          reference_x: stored.reference_x ?? null,
          reference_y: stored.reference_y ?? null,
          meters_per_pixel: stored.meters_per_pixel ?? null,
        });
        state.setIsProcessing(false);
        toastSaved(scaleSavedMessage(values.meters_per_pixel));
      },
      'Could not store the scale',
    );
  };

// Removes a Lageplan with the measure points on it
// (StatusViewSet.delete_lageplan), then reloads the location's points.
export const planRemover =
  (state: LageplanWizardState) => (plan: WizardLageplan) => {
    const { selectedLocationId } = state;
    if (selectedLocationId === null) {
      return;
    }
    void state.post(
      '/v1/status/measure_points/delete_lageplan/',
      { location_id: selectedLocationId, lageplan_id: plan.id },
      (response: { data?: { removed_points?: number } }) => {
        state.setConfirmAction(null);
        state.setLageplans((current) =>
          current.filter((existing) => existing.id !== plan.id),
        );
        state.reload();
        const removed = response?.data?.removed_points ?? 0;
        toastSaved(
          `Lageplan "${planLabel(plan)}" removed${removed ? ` with ${removed} measure point(s)` : ''}.`,
        );
      },
      'Could not remove the Lageplan',
      () => state.setConfirmAction(null),
    );
  };

// Renames a Lageplan (StatusViewSet.rename_lageplan); an empty name clears
// it, the plan is then shown by its file name.
export const planRenamer =
  (state: LageplanWizardState, updatePlan: PlanUpdater) =>
  (plan: WizardLageplan, name: string) => {
    const { selectedLocationId } = state;
    if (selectedLocationId === null) {
      return;
    }
    const trimmed = name.trim();
    if (trimmed === (plan.name ?? '').trim()) {
      state.setRenaming(null);
      return;
    }
    void state.post(
      '/v1/status/measure_points/rename_lageplan/',
      { location_id: selectedLocationId, lageplan_id: plan.id, name: trimmed },
      (response: { data?: { name?: string | null } }) => {
        const stored = response?.data?.name ?? null;
        updatePlan(plan.id, { name: stored });
        state.setRenaming(null);
        state.setIsProcessing(false);
        toastSaved(
          `Lageplan renamed to “${planLabel({ ...plan, name: stored })}”.`,
        );
      },
      'Could not rename the Lageplan',
      () => state.setRenaming(null),
    );
  };

// Moves a plan one place earlier (-1) or later (+1) and stores the order
// (StatusViewSet.order_lageplans). The first is the main plan - when it
// changes, the points without a plan are tied to the old one (backend and
// here), so they stay where they are shown.
export const planMover =
  (state: LageplanWizardState) => (index: number, delta: -1 | 1) => {
    const { selectedLocationId, lageplans, setLageplans } = state;
    const reordered = swappedPlans(lageplans, index, delta);
    if (selectedLocationId === null || reordered === null) {
      return;
    }
    const previous = lageplans;
    const oldMainId = previous[0]?.id ?? null;
    setLageplans(reordered);
    void state.post(
      '/v1/status/measure_points/order_lageplans/',
      {
        location_id: selectedLocationId,
        lageplan_ids: reordered.map((plan) => plan.id),
      },
      () => {
        if (oldMainId !== null && reordered[0].id !== oldMainId) {
          state.setMeasurePoints((current) => pointsTiedTo(current, oldMainId));
          state.setPlacedSensors((current) =>
            sensorsTiedTo(current, oldMainId),
          );
        }
        state.setIsProcessing(false);
      },
      'Could not change the order',
      () => setLageplans(previous),
    );
  };
