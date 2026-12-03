import { lazy, Suspense } from 'react';
import { Spinner } from 'react-bootstrap';
import { useAuth } from '../../hooks/CoreAuthProvider';
import usePermissions from '../../hooks/usePermissions';
import { staffFlags } from './access';
import '../components/ui/kit/kit.css';
import './LageplanWizard.css';
import {
  Notice,
  TargetStepContext,
  LageplanWizardHead,
} from './LageplanWizardComponents';
import { LageplanLocationStep } from './LageplanWizardSetupSteps';
import {
  useLageplanWizardState,
  useLocationSelection,
  useMeasurePointsLoad,
  useWizardLocations,
} from './useLageplanWizardState';
import { useWizardTargetStep } from './useWizardTargetStep';

// Steps 2 ff.: loaded only once a location is selected - their code too.
const LageplanWizardLocationSteps = lazy(
  () => import('./LageplanWizardLocationSteps'),
);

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
  const { selectedLocationId } = state;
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
        {selectedLocationId !== null && (
          <Suspense
            fallback={
              <div
                className="d-flex justify-content-center py-4 text-muted"
                data-testid="lageplan-wizard-steps-loading"
              >
                <Spinner animation="border" size="sm" />
              </div>
            }
          >
            <LageplanWizardLocationSteps
              auth={auth}
              state={state}
              locationId={selectedLocationId}
              selectedLocation={selectedLocation}
              canEditDevices={canEditDevices}
              canEditLocation={canEditLocation}
              staff={staff}
            />
          </Suspense>
        )}
      </div>
    </TargetStepContext.Provider>
  );
};

export default LageplanWizardView;
