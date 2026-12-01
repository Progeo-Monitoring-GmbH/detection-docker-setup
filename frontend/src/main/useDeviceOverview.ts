import { useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { locationQuery, type Overview, type OverviewDevice } from './deviceListModel';

/**
 * The devices of one location (/v1/status/location_devices/): the list,
 * then - staff - their ping in a second request, so the list shows without
 * waiting for it. Also the staff switch "notify on measurements".
 */
const useDeviceOverview = (canList: boolean, isStaff: boolean) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [pinging, setPinging] = useState(false);
  // Devices whose "notify on measurements" switch is being saved.
  const [notifySaving, setNotifySaving] = useState<number[]>([]);
  // Answers of an older selection are dropped.
  const requestRef = useRef(0);

  const loadOverview = (id: number, ping: boolean) => {
    if (!canList) {
      return Promise.resolve();
    }
    // A new request replaces a running one (its answer is dropped).
    const request = ++requestRef.current;
    setLoading(!ping);
    setPinging(ping);
    return axiosConfig.perform_get(
      auth,
      `/v1/status/location_devices/?location=${id}${ping ? '&ping=1' : ''}`,
      (response) => {
        if (request !== requestRef.current) {
          return;
        }
        const data = response?.data as Overview;
        setOverview(data);
        setLoading(false);
        setPinging(false);
        // Staff: ping right after the list is shown.
        if (!ping && isStaff && data?.devices?.some((device) => device.ip)) {
          void loadOverview(id, true);
        }
      },
      (error) => {
        if (request !== requestRef.current) {
          return;
        }
        showRequestError(enqueueSnackbar, t('devices_load_failed'), error);
        setLoading(false);
        setPinging(false);
      },
    );
  };

  /** Another location (or none): its devices replace the shown ones. */
  const showLocation = (id: number | null) => {
    setOverview(null);
    if (id === null) {
      requestRef.current += 1;
      setLoading(false);
      setPinging(false);
      return;
    }
    void loadOverview(id, false);
  };

  /** Reloads the list (not pinged) - nothing without a location. */
  const reload = (id: number | null) => {
    if (id !== null) {
      void loadOverview(id, false);
    }
  };

  const setNotify = (device: OverviewDevice, enabled: boolean, locationId: number | null) => {
    setNotifySaving((ids) => [...ids, device.id]);
    const done = () => setNotifySaving((ids) => ids.filter((id) => id !== device.id));
    void axiosConfig.perform_post(
      auth,
      // ?location=: device ids are only unique within one project database.
      `/v1/device/${device.id}/notify_on_measurements/${locationQuery(device.location ?? locationId)}`,
      { enabled },
      () => {
        setOverview((current) =>
          current && {
            ...current,
            devices: current.devices.map((row) =>
              row.id === device.id ? { ...row, notify_on_measurements: enabled } : row,
            ),
          },
        );
        showSuccessBar(enqueueSnackbar, t(enabled ? 'devices_notify_on' : 'devices_notify_off'));
        done();
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('devices_notify_failed'), error);
        done();
      },
    );
  };

  return { overview, loading, pinging, notifySaving, loadOverview, showLocation, reload, setNotify };
};

export default useDeviceOverview;
