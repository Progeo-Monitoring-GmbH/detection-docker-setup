/**
 * Step 3/4 of the Lageplan wizard without an import: sensors placed by hand
 * on the canvas, then stored as the location's measure points. Part of
 * usePointActions (useLageplanWizardActions.ts).
 */
import {
  deviceLabel,
  type MeasurePoint,
  placedFromPoints,
  type WizardSensor,
} from './lageplanWizardUtils';
import {
  manualSensorsPayload,
  nextUnplacedDeviceId,
  withPlacedSensor,
} from './lageplanWizardLogic';
import {
  type LageplanWizardDerived,
  type LageplanWizardState,
  toastSaved,
} from './useLageplanWizardState';

// Stores the sensors placed by hand as the location's measure points.
const manualSensorsSaver = (state: LageplanWizardState) => async () => {
  const { selectedLocationId } = state;
  if (selectedLocationId === null) {
    return;
  }

  await state.post(
    '/v1/status/measure_points/',
    {
      location_id: selectedLocationId,
      points: manualSensorsPayload(state.placedSensors),
    },
    (response) => {
      const stored: MeasurePoint[] = Array.isArray(response?.data?.points)
        ? response.data.points
        : [];
      state.showStoredPoints(stored);
      state.setActiveDeviceId(null);
      state.setIsProcessing(false);
      toastSaved(`${stored.length} sensor(s) saved.`);
    },
    'Could not store the sensors',
  );
};

const activeSensorPlacer =
  (state: LageplanWizardState, derived: LageplanWizardDerived) =>
  (nx: number, ny: number) => {
    const { activeDevice } = derived;
    if (!activeDevice) {
      return;
    }
    // Placing a sensor that sits on another plan moves it to this one.
    const placed: WizardSensor = {
      deviceId: activeDevice.id,
      label: deviceLabel(activeDevice),
      nx,
      ny,
      lageplanId: state.selectedPlanId,
    };
    state.setPlacedSensors((current) => withPlacedSensor(current, placed));
    state.setPlacementDirty(true);
    // Continue with the next sensor that has no point yet.
    state.setActiveDeviceId(
      nextUnplacedDeviceId(state.devices, activeDevice.id, derived.placedIds),
    );
  };

export const useManualPlacement = (
  state: LageplanWizardState,
  derived: LageplanWizardDerived,
) => {
  const {
    selectedPlanId,
    devices,
    activeDeviceId,
    setPlacedSensors,
    setActiveDeviceId,
    setPlacementDirty,
  } = state;
  const { activeDevice } = derived;

  const moveSensor = (deviceId: number, nx: number, ny: number) => {
    setPlacedSensors((current) =>
      current.map((sensor) =>
        sensor.deviceId === deviceId
          ? { ...sensor, nx, ny, lageplanId: selectedPlanId }
          : sensor,
      ),
    );
    setPlacementDirty(true);
  };

  // The canvas' placement mode (step 4) while sensors are set by hand.
  const placement = {
    sensors: derived.planSensors,
    activeDeviceId,
    activeLabel: activeDevice ? deviceLabel(activeDevice) : undefined,
    onPlace: activeSensorPlacer(state, derived),
    onMove: moveSensor,
    onSelect: setActiveDeviceId,
  };

  return {
    removeActiveSensor: () => {
      setPlacedSensors((current) =>
        current.filter((sensor) => sensor.deviceId !== activeDeviceId),
      );
      setPlacementDirty(true);
    },
    discardPlacement: () => {
      setPlacedSensors(placedFromPoints(state.measurePoints, devices));
      setActiveDeviceId(null);
      setPlacementDirty(false);
    },
    handleSaveManualSensors: manualSensorsSaver(state),
    canvasPlacement: derived.manualPlacement ? placement : undefined,
  };
};
