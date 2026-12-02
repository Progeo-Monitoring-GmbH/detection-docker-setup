import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  errorReason,
  showErrorBar,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import type { LocationDetail } from './locationTypes';
import type { PortalOutletContext } from './LocationPortalLayout';
import { locationPatchBody, mergeSaved } from './objektForm';
import type { FormState } from './objektForm';

type LocationContext = Pick<
  PortalOutletContext,
  'location' | 'locationId' | 'setLocation'
>;

type SaveStep = LocationContext & {
  form: FormState;
  onFailed: (error: unknown) => void;
};

// The customer's project number, then (`next`) the rest of the form.
const useSaveCustomerProjectNr = ({
  location,
  locationId,
  setLocation,
  form,
  onFailed,
  canEditCustomerProjectNr,
}: SaveStep & { canEditCustomerProjectNr: boolean }) => {
  const auth = useAuth();
  return (next: () => void) => {
    if (
      !canEditCustomerProjectNr ||
      form.customer_project_nr.trim() === (location?.customer_project_nr ?? '')
    ) {
      next();
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/customer-project-nr/`,
      { customer_project_nr: form.customer_project_nr },
      (response) => {
        const value = (response?.data?.location?.customer_project_nr ??
          null) as string | null;
        setLocation((current) =>
          current ? { ...current, customer_project_nr: value } : current,
        );
        next();
      },
      onFailed,
    );
  };
};

// The rest of the form (PATCH /v1/location/<id>/).
const useSaveLocationForm = ({
  locationId,
  setLocation,
  form,
  onFailed,
  onSaved,
}: SaveStep & { onSaved: () => void }) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  return () => {
    void axiosConfig.perform_patch(
      auth,
      `/v1/location/${locationId}/`,
      locationPatchBody(form),
      (response) => {
        // The other tabs (product: lines or heatmap, header) see the saved values at once.
        // A changed address moves the map marker: the backend looks the
        // position up again and answers with it (plus `geocode`).
        const { geocode: geocodeStatus, ...saved } = (response?.data ??
          {}) as Partial<LocationDetail> & {
          geocode?: 'updated' | 'not_found' | 'no_address';
        };
        setLocation((current) =>
          current ? mergeSaved(current, saved) : current,
        );
        showSuccessBar(enqueueSnackbar, t('objekt_saved'));
        if (geocodeStatus === 'updated') {
          showSuccessBar(enqueueSnackbar, t('objekt_geocode_updated'));
        } else if (geocodeStatus === 'not_found') {
          showErrorBar(enqueueSnackbar, t('objekt_geocode_not_found'));
        }
        onSaved();
      },
      onFailed,
    );
  };
};

/** "Speichern": the customer's project number, then the rest of the form. */
export const useObjektSave = ({
  canEditCustomerProjectNr,
  canSaveLocation,
  ...context
}: LocationContext & {
  form: FormState;
  canEditCustomerProjectNr: boolean;
  canSaveLocation: boolean;
}) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);

  const onFailed = (error: unknown) => {
    showErrorBar(
      enqueueSnackbar,
      t('objekt_save_error', { reason: errorReason(error) }),
    );
    setSaving(false);
  };
  const saveCustomerProjectNr = useSaveCustomerProjectNr({
    ...context,
    onFailed,
    canEditCustomerProjectNr,
  });
  const saveLocation = useSaveLocationForm({
    ...context,
    onFailed,
    onSaved: () => setSaving(false),
  });

  const save = () => {
    setSaving(true);
    if (!canSaveLocation) {
      saveCustomerProjectNr(() => {
        showSuccessBar(enqueueSnackbar, t('objekt_saved'));
        setSaving(false);
      });
      return;
    }
    saveCustomerProjectNr(saveLocation);
  };

  return { saving, save };
};

/** The map position: geocoding the saved address, or (staff) set by hand. */
export const useObjektPosition = ({
  locationId,
  setLocation,
}: Omit<LocationContext, 'location'>) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [geocoding, setGeocoding] = useState(false);
  const [savingPosition, setSavingPosition] = useState(false);

  // `force`: staff look a set position up again (the address was wrong).
  const geocode = (force = false) => {
    setGeocoding(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/geocode/`,
      force ? { force: true } : {},
      (response) => {
        const { latitude, longitude } = response?.data || {};
        setLocation((prev) => (prev ? { ...prev, latitude, longitude } : prev));
        showSuccessBar(enqueueSnackbar, t('objekt_geocode_done'));
        setGeocoding(false);
      },
      (error) => {
        showErrorBar(
          enqueueSnackbar,
          t('objekt_geocode_error', { reason: errorReason(error) }),
        );
        setGeocoding(false);
      },
    );
  };

  // Staff: a position typed in by hand (the address finds nothing, or the wrong spot).
  const savePosition = (latitude: number, longitude: number) => {
    setSavingPosition(true);
    void axiosConfig.perform_patch(
      auth,
      `/v1/location/${locationId}/`,
      { latitude, longitude },
      (response) => {
        const saved = (response?.data ?? {}) as Partial<LocationDetail>;
        setLocation((current) =>
          current
            ? mergeSaved(current, {
                latitude: saved.latitude ?? latitude,
                longitude: saved.longitude ?? longitude,
              })
            : current,
        );
        showSuccessBar(enqueueSnackbar, t('objekt_position_saved'));
        setSavingPosition(false);
      },
      (error) => {
        showErrorBar(
          enqueueSnackbar,
          t('objekt_save_error', { reason: errorReason(error) }),
        );
        setSavingPosition(false);
      },
    );
  };

  return { geocoding, geocode, savingPosition, savePosition };
};
