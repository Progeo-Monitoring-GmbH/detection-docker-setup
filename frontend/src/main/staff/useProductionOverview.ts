import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import {
  overviewUrl,
  QS_URL,
  type ProductionOverview,
  type QsStatus,
} from './production';

/**
 * The production overview of the chosen order (null: all orders), the
 * selected sensor records and the QS decision for them - which reloads the
 * overview once saved.
 */
export const useProductionOverview = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [order, setOrder] = useState<string | null>(null);
  const [data, setData] = useState<ProductionOverview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    axiosConfig.perform_get(
      auth,
      overviewUrl(order),
      (response: { data: ProductionOverview }) => setData(response.data),
      (error: unknown) =>
        showRequestError(enqueueSnackbar, t('pr_load_failed'), error),
    );
  }, [auth, enqueueSnackbar, order, t]);

  useEffect(() => {
    load();
  }, [load]);

  const decide = useCallback(
    (ids: string[], qs: QsStatus) => {
      if (!ids.length) {
        return;
      }
      setBusy(true);
      axiosConfig.perform_post(
        auth,
        QS_URL,
        { sensor_record_ids: ids, qs },
        () => {
          setBusy(false);
          // Only the decided ones - the other panel's selection stays.
          setSelected(
            (previous) =>
              new Set([...previous].filter((id) => !ids.includes(id))),
          );
          enqueueSnackbar(t('pr_qs_saved', { count: ids.length }), {
            variant: 'success',
          });
          load();
        },
        (error: unknown) => {
          setBusy(false);
          showRequestError(enqueueSnackbar, t('pr_qs_failed'), error);
        },
      );
    },
    [auth, enqueueSnackbar, load, t],
  );

  return { order, setOrder, data, selected, setSelected, busy, decide };
};
