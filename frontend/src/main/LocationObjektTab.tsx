import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { PortalOutletContext } from './LocationPortalLayout';
import LocationStandortPanel from './LocationStandortPanel';
import { useProgeoRole } from './roleModel';
import { CUSTOMER_ADMIN, useAccess } from './access';
import { isAddressDirty, toForm } from './objektForm';
import type { FormState } from './objektForm';
import { useObjektPosition, useObjektSave } from './useObjektActions';
import {
  AddressSection,
  ContactSection,
  ProductSection,
  ProjectSection,
} from './LocationObjektSections';
import './LocationObjektTab.css';

// The pure helpers live in objektForm.ts (tested via this module).
export { onlineSince } from './objektForm';

/** Who may edit what on the Objekt tab. */
const useObjektPermissions = () => {
  const role = useProgeoRole();
  const { isStaffOrSuperuser, can } = useAccess();
  const canEditContact = role !== 'nutzer';
  const canEditIdentity = role === 'progeo-admin';
  return {
    isStaffOrSuperuser,
    canEditContact,
    canEditIdentity,
    // The product: staff and superusers (the backend refuses anyone else's change).
    canEditProduct: isStaffOrSuperuser,
    // The customer's own project number: staff and customer admins see and
    // edit it (its own endpoint - customer admins may lack module_locations_edit).
    canEditCustomerProjectNr: isStaffOrSuperuser || can(CUSTOMER_ADMIN),
    canSaveLocation: canEditContact || canEditIdentity,
  };
};

/** "Speichern" for who may save anything, else the no-permission hint. */
const SaveRow = ({
  canSave,
  saving,
  onSave,
  noPermission,
}: {
  canSave: boolean;
  saving: boolean;
  onSave: () => void;
  noPermission: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <>
      {canSave && (
        <div>
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="objekt-save"
            data-testid="objekt-save"
          >
            {saving ? t('ui_loading') : t('objekt_save')}
          </button>
        </div>
      )}
      {noPermission && (
        <span
          className="objekt-no-permission"
          data-testid="objekt-no-permission"
        >
          {t('ui_no_permission_edit')}
        </span>
      )}
    </>
  );
};

/**
 * Objekt tab: the mockup's editable object-detail sections plus a Standort
 * (location) side panel. Only real ProgeoLocation fields are shown - mockup
 * fields with no backend equivalent (Kunden-Nr., Owner, Dachfläche, ...) are
 * intentionally omitted rather than fabricated.
 */
const LocationObjektTab = () => {
  const context = useOutletContext<PortalOutletContext>();
  const { location } = context;
  const { t } = useTranslation();
  const can = useObjektPermissions();

  const [form, setForm] = useState<FormState>(() => toForm(location));
  useEffect(() => {
    setForm(toForm(location));
  }, [location]);
  const set = (field: keyof FormState) => (value: string) =>
    setForm((prev) => ({ ...prev, [field]: value }));

  const { saving, save } = useObjektSave({ ...context, form, ...can });
  const position = useObjektPosition(context);
  const sectionProps = { form, set, location };

  return (
    <div className="objekt-tab" data-testid="page-location-objekt">
      <div className="objekt-main">
        <ProjectSection {...sectionProps} {...can} />
        <ProductSection {...sectionProps} canEditProduct={can.canEditProduct} />
        <AddressSection {...sectionProps} canEditContact={can.canEditContact} />
        {/* Ansprechpartner: staff (and superusers) only. */}
        {can.isStaffOrSuperuser && <ContactSection {...sectionProps} {...can} />}
        <SaveRow
          canSave={can.canSaveLocation || can.canEditCustomerProjectNr}
          saving={saving}
          onSave={save}
          noPermission={!can.canEditContact && !can.canEditCustomerProjectNr}
        />
      </div>

      <div className="objekt-side">
        <LocationStandortPanel
          location={location}
          onGeocode={can.canEditContact ? () => position.geocode() : undefined}
          geocoding={position.geocoding}
          // The backend geocodes the saved address - unsaved edits have to be saved first.
          geocodeBlockedReason={
            isAddressDirty(form, location)
              ? t('objekt_geocode_save_first')
              : undefined
          }
          staffPosition={
            can.isStaffOrSuperuser
              ? {
                  onRegeocode: () => position.geocode(true),
                  onSave: position.savePosition,
                  saving: position.savingPosition,
                }
              : undefined
          }
        />
      </div>
    </div>
  );
};

export default LocationObjektTab;
