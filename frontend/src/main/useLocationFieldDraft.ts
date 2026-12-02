import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import type { PortalOutletContext } from './LocationPortalLayout';

/**
 * A location setting saved as soon as it is changed (PATCH /v1/location/<id>/):
 * the last choice made here wins over the outlet's (possibly stale) location,
 * keyed by locationId so switching objects drops it; a failed save goes back
 * to the value before.
 */
export const useLocationFieldDraft = <V>(
  locationId: PortalOutletContext['locationId'],
  saved: V,
  bodyOf: (value: V) => Record<string, unknown>,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{
    locationId: typeof locationId;
    value: V;
  } | null>(null);
  const value = draft?.locationId === locationId ? draft.value : saved;

  const save = (next: V) => {
    const previous = value;
    setDraft({ locationId, value: next });
    void axiosConfig.perform_patch(
      auth,
      `/v1/location/${locationId}/`,
      bodyOf(next),
      () => showSuccessBar(enqueueSnackbar, t('einstell_saved')),
      (error) => {
        setDraft({ locationId, value: previous });
        showRequestError(enqueueSnackbar, 'Could not save', error);
      },
    );
  };

  return [value, save] as const;
};
