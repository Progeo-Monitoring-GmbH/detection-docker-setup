import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { setLocationFlags } from '../components/location/locationFlags';

/** A row of GET /v1/notification-location/. */
export type NotificationLocation = {
  id: number;
  name: string | null;
  project_id: number | null;
  city: string | null;
  account_name: string | null;
  notifications_disabled: boolean;
  open_cases: number;
  withheld_last_week: number;
};

export type Filter = 'disabled' | 'enabled' | 'all';
export type Counts = { disabled: number; enabled: number };

const API_URL = '/v1/notification-location/';

export const matches = (row: NotificationLocation, needle: string) =>
  [row.name, row.project_id, row.account_name, row.city].some(
    (value) => value != null && String(value).toLowerCase().includes(needle),
  );

/** The rows and counts of the filter; `load` asks again. */
export const useNotificationLocations = (filter: Filter) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [rows, setRows] = useState<NotificationLocation[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [loading, setLoading] = useState(true);

  // `loading` is switched on by whoever asks for the reload (initial state,
  // filter change, refresh) - not inside the effect.
  const load = useCallback(() => {
    void axiosConfig.perform_get(
      auth,
      `${API_URL}?state=${filter}`,
      (response) => {
        setRows((response?.data?.locations ?? []) as NotificationLocation[]);
        setCounts((response?.data?.counts ?? null) as Counts | null);
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        showRequestError(
          enqueueSnackbar,
          t('notification_locations_load_error'),
          error,
        );
      },
    );
  }, [auth, enqueueSnackbar, filter, t]);

  useEffect(() => {
    load();
  }, [load]);

  const { busy, toggle } = useNotificationToggle(setRows, setCounts);

  return { rows, counts, loading, setLoading, load, busy, toggle };
};

/**
 * A row's switch: the saved state into the row (it stays in the list until
 * the next reload) and the location flags store, the new counts.
 */
const useNotificationToggle = (
  setRows: (
    update: (rows: NotificationLocation[]) => NotificationLocation[],
  ) => void,
  setCounts: (counts: Counts) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState<Record<number, boolean>>({});

  const toggle = useCallback(
    (row: NotificationLocation) => {
      const disabled = !row.notifications_disabled;
      setBusy((current) => ({ ...current, [row.id]: true }));
      void axiosConfig.perform_post(
        auth,
        `${API_URL}${row.id}/toggle/`,
        { disabled },
        (response) => {
          const saved = response?.data?.location as
            NotificationLocation | undefined;
          const now = saved?.notifications_disabled ?? disabled;
          setRows((current) =>
            current.map((entry) =>
              entry.id === row.id
                ? { ...entry, notifications_disabled: now }
                : entry,
            ),
          );
          if (response?.data?.counts) {
            setCounts(response.data.counts as Counts);
          }
          setLocationFlags(row.id, { notifications_disabled: now });
          setBusy((current) => ({ ...current, [row.id]: false }));
          showSuccessBar(
            enqueueSnackbar,
            t(
              now
                ? 'notification_locations_switched_off'
                : 'notification_locations_switched_on',
              { name: row.name || row.project_id || row.id },
            ),
          );
        },
        (error) => {
          setBusy((current) => ({ ...current, [row.id]: false }));
          showRequestError(
            enqueueSnackbar,
            t('notification_locations_toggle_error'),
            error,
          );
        },
      );
    },
    [auth, enqueueSnackbar, setCounts, setRows, t],
  );

  return { busy, toggle };
};
