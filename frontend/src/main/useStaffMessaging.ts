import { useCallback, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import type { MessagingState, Suppression } from './staffMessagingTypes';

/** The messaging state of this server, loaded on mount and by `fetchState`. */
const useMessagingState = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [state, setState] = useState<MessagingState | null>(null);
  const [loading, setLoading] = useState(true);

  // `loading` is only the first load's spinner - a refresh keeps the shown state.
  const fetchState = useCallback(() => {
    void axiosConfig.perform_get(
      auth,
      '/api/auth-support/staff/messaging/',
      (result) => {
        setState(result?.data as MessagingState);
        setLoading(false);
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          t('staff_messaging_load_error'),
          error,
        );
        setLoading(false);
      },
    );
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  return { state, loading, fetchState };
};

/** The staff actions: release the emergency brake, lift a suppression - then reload. */
const useMessagingActions = (fetchState: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState(false);

  const post = (url: string, successMessage: string) => {
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      url,
      {},
      () => {
        showSuccessBar(enqueueSnackbar, successMessage);
        setBusy(false);
        fetchState();
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          t('staff_messaging_action_error'),
          error,
        );
        setBusy(false);
      },
    );
  };

  const resetBreaker = () =>
    post(
      '/api/auth-support/staff/messaging/breaker/reset/',
      t('staff_messaging_breaker_reset_done'),
    );

  const deleteSuppression = (suppression: Suppression) =>
    post(
      `/api/auth-support/staff/messaging/suppressions/${suppression.id}/delete/`,
      t('staff_messaging_suppression_deleted'),
    );

  return { busy, resetBreaker, deleteSuppression };
};

/** Loads the messaging state of this server and runs the staff actions on it. */
export const useStaffMessaging = () => {
  const { state, loading, fetchState } = useMessagingState();
  const { busy, resetBreaker, deleteSuppression } = useMessagingActions(fetchState);
  return { state, loading, busy, fetchState, resetBreaker, deleteSuppression };
};
