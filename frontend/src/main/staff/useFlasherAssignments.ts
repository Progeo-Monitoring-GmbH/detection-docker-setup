import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import {
  ASSIGNMENTS_URL,
  REMOVE_ASSIGNMENTS_URL,
  type AssignmentsOverview,
  type AssignRequest,
} from './flasherAssignments';

/**
 * The data of /staff/flasher/ and its writes: assign (also to change a
 * router's include_credentials - assigning again sets it) and remove. Every
 * write reloads the overview.
 */
export const useFlasherAssignments = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<AssignmentsOverview | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    axiosConfig.perform_get(
      auth,
      ASSIGNMENTS_URL,
      (response: { data: AssignmentsOverview }) => setData(response.data),
      (error: unknown) =>
        showRequestError(enqueueSnackbar, t('fa_load_failed'), error),
    );
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    load();
  }, [load]);

  const write = useCallback(
    (url: string, body: unknown, success: string, onDone?: () => void) => {
      setBusy(true);
      axiosConfig.perform_post(
        auth,
        url,
        body,
        () => {
          setBusy(false);
          enqueueSnackbar(success, { variant: 'success' });
          onDone?.();
          load();
        },
        (error: unknown) => {
          setBusy(false);
          showRequestError(enqueueSnackbar, t('fa_save_failed'), error);
        },
      );
    },
    [auth, enqueueSnackbar, load, t],
  );

  const assign = useCallback(
    (request: AssignRequest, onDone?: () => void) =>
      write(
        ASSIGNMENTS_URL,
        request,
        t('fa_assigned', {
          count: request.profiles.length + request.routers.length,
        }),
        onDone,
      ),
    [t, write],
  );

  const remove = useCallback(
    (ids: number[]) =>
      write(
        REMOVE_ASSIGNMENTS_URL,
        { ids },
        t('fa_removed', { count: ids.length }),
      ),
    [t, write],
  );

  return { data, busy, assign, remove };
};
