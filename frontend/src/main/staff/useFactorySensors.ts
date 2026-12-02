import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import { SENSORS_URL, type SensorsOverview } from './factorySensors';

/** The factory sensors of a project (null: all) and how to reload them. */
export const useFactorySensors = (project: string | null) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<SensorsOverview | null>(null);

  const load = useCallback(() => {
    const url =
      project === null
        ? SENSORS_URL
        : `${SENSORS_URL}?projekt=${encodeURIComponent(project)}`;
    axiosConfig.perform_get(
      auth,
      url,
      (response: { data: SensorsOverview }) => setData(response.data),
      (error: unknown) =>
        showRequestError(enqueueSnackbar, t('fs_load_failed'), error),
    );
  }, [auth, enqueueSnackbar, project, t]);

  useEffect(() => {
    load();
  }, [load]);

  return { data, load };
};
