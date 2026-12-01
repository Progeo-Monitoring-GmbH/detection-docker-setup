import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { useAccess } from './access';
import { isDemoUser } from './demo';

/** What the status page lets the user do (`demo`: the public demo view). */
export const useStatusAccess = (demo: boolean) => {
  const auth = useAuth();
  const { hasPermission, isStaffOrSuperuser } = useAccess();
  // The demo user sees the regular portal, but no actions with real side
  // effects (a measurement request reaches the devices).
  const readOnlyDemo = demo || isDemoUser(auth.user);
  const djangoAdmin = !readOnlyDemo && isStaffOrSuperuser;
  return {
    readOnlyDemo,
    // Battery charts are device maintenance - staff (and superusers) only.
    isStaff: !demo && isStaffOrSuperuser,
    // The page needs module_locations_enabled, its measurement data (history,
    // range, Verdachtsstellen) module_measurements_enabled - staff and
    // superusers pass without it, as in the backend (require_module_permissions).
    canSeeMeasurements:
      demo ||
      isStaffOrSuperuser ||
      hasPermission('module_measurements_enabled'),
    // The full heatmaps (heat, frame slider, Potenzierungsfaktor) - held for
    // real: staff too need module_heatmap_advanced (only superusers pass,
    // hasPermission). Without it the plan shows the Verdachtsstellen only.
    canSeeHeatmaps: !demo && hasPermission('module_heatmap_advanced'),
    // The Zeitreihe tab and the Verdachtsstellen panel - held for real like
    // the heatmaps (new users get both, DEFAULT_USER_PERMISSIONS); the public
    // demo shows them.
    canSeeTimeseries: demo || hasPermission('module_status_timeseries_enabled'),
    canSeeSuspicionPanel:
      demo || hasPermission('module_status_sus_leaks_enabled'),
    canEditInDjango:
      djangoAdmin && hasPermission('module_locations_django_edit'),
    canDeleteInDjango:
      djangoAdmin && hasPermission('module_locations_django_delete'),
  };
};
