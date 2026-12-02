import { useOutletContext } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import type { PortalOutletContext } from './LocationPortalLayout';
import ThresholdMixerPanel from './ThresholdMixerPanel';
import { useProgeoRole } from './roleModel';
import { staffFlags } from './access';
import { EinstellungenSystemPanel } from './EinstellungenSystemPanel';
import { EinstellungenObjektleitung } from './EinstellungenObjektleitung';
import './LocationEinstellungenTab.css';

/**
 * Einstellungen: object-level + per-measurement-point thresholds (the
 * ThresholdMixerPanel),
 * per-device system config (+ the new "PE geschaltet" flag), and
 * Objektleitung (responsible ProGeo staff, reusing ProgeoAccess/the same
 * access endpoints as Rechte, filtered to staff users - no separate
 * relation needed).
 */
const LocationEinstellungenTab = () => {
  const { location, locationId } = useOutletContext<PortalOutletContext>();
  const auth = useAuth();
  const { hasPermission } = usePermissions();
  const role = useProgeoRole();
  // The backend lets staff and superusers assign ProGeo staff / an
  // Objektleitung by email (locations_viewset._objektleitung_user).
  const canAssignByEmail = staffFlags(auth?.user).isStaffOrSuperuser;

  // Each setting is gated by the permission its endpoint checks:
  // PATCH /v1/location/ + measurepoints -> module_locations_edit,
  // PATCH /v1/device/ -> module_devices_edit, access (Objektleitung)
  // -> module_notifications_add (assign) / module_notifications_edit (remove).
  const canEdit = hasPermission('module_locations_edit');

  return (
    <div className="einstell-tab" data-testid="page-location-einstellungen">
      <ThresholdMixerPanel
        // A fresh panel (drafts, selection) per object.
        key={locationId}
        locationId={locationId}
        initialObjectThreshold={location?.alarm_threshold ?? null}
        canEdit={canEdit}
      />
      <EinstellungenSystemPanel
        location={location}
        locationId={locationId}
        canEdit={canEdit}
        canEditDevices={hasPermission('module_devices_edit')}
        // Same rule as the Objekt tab's product field.
        canEditProduct={role === 'progeo-admin'}
      />
      <EinstellungenObjektleitung
        locationId={locationId}
        canAssignStaff={hasPermission('module_notifications_add')}
        canRemoveStaff={hasPermission('module_notifications_edit')}
        canAssignByEmail={canAssignByEmail}
      />
    </div>
  );
};

export default LocationEinstellungenTab;
