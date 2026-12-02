import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import usePolledGet from './usePolledGet';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';

/** A bundle of /v1/device/<id>/firmware/ - with whether it can go on remotely. */
export type FirmwareBundle = {
  id: string;
  release: string | null;
  firmware: string | null;
  created: string | null;
  latest_in: string[];
  remote: boolean;
  reason: string | null;
};

export type UpdateState = {
  command_id: number;
  phase: 'reading_config' | 'upgrading';
  status: 'pending' | 'sent' | 'success' | 'failed' | 'timeout' | 'expired' | 'cancelled';
  /** Still running - no new update until it finished or stopped downloading. */
  running: boolean;
  from: string | null;
  to: string | null;
  target: string | null;
  error: string | null;
};

type FirmwareResponse = { current: string | null; bundles: FirmwareBundle[]; update: UpdateState | null };

const REFRESH_MS = 5000;

/** Where it can be taken remotely, and the other bundles (not the current one) with their reason. */
export const bundleChoices = (data: FirmwareResponse) => ({
  running: data.update?.running ?? false,
  remote: data.bundles.filter((bundle) => bundle.remote),
  others: data.bundles.filter((bundle) => !bundle.remote && bundle.id !== data.current),
});

/**
 * The firmware state of one controller, polled while an update runs, the
 * chosen target bundle and the start of an update.
 */
const useFirmwareUpdate = (deviceId: number, query: string, onChanged: () => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<FirmwareResponse | null>(null);
  const [target, setTarget] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = `/v1/device/${deviceId}/firmware/`;

  const load = usePolledGet<FirmwareResponse>(
    `${base}${query}`,
    (next) => {
      setData(next);
      setTarget((current) => {
        const remote = (next?.bundles ?? []).filter((bundle) => bundle.remote);
        return remote.some((bundle) => bundle.id === current) ? current : (remote[0]?.id ?? '');
      });
      return Boolean(next?.update?.running);
    },
    (error) => showRequestError(enqueueSnackbar, t('device_firmware_load_failed'), error),
    REFRESH_MS,
    [deviceId, query],
  );

  const start = () => {
    setBusy(true);
    setConfirming(false);
    void axiosConfig.perform_post(
      auth,
      `${base}update/${query}`,
      { bundle: target },
      () => {
        setBusy(false);
        showSuccessBar(enqueueSnackbar, t('device_firmware_started', { bundle: target }));
        load();
        onChanged();
      },
      (error) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('device_firmware_start_failed'), error);
      },
    );
  };

  // Another target closes the confirmation.
  const selectTarget = (value: string) => {
    setTarget(value);
    setConfirming(false);
  };

  return { data, target, selectTarget, confirming, setConfirming, busy, start };
};

export default useFirmwareUpdate;
