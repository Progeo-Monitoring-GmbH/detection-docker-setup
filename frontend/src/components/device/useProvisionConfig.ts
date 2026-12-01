import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import {
  isM5Model,
  m5SettingsInvalid,
  previewRequest,
  type ProvisionedDevice,
  type ProvisionPreview,
  type ProvisionSettings,
} from './deviceProvision';

/** The created device of a confirm answer - null without its id. */
const createdDevice = (
  device: { id?: unknown; raw_hash?: unknown } | undefined,
  preview: ProvisionPreview,
  locationId: number,
): ProvisionedDevice | null =>
  device?.id != null
    ? {
        id: Number(device.id),
        location: locationId,
        raw_hash: String(device.raw_hash ?? preview.device_hash),
        is_m5: preview.config_format === 'm5',
      }
    : null;

/**
 * The generated config of "Gerät hinzufügen" (preview: device_hash and
 * transfer token from the backend) and its confirmation, which creates the
 * device.
 */
const useProvisionConfig = (
  locationId: number,
  m5Model: string,
  onCreated: (device: ProvisionedDevice) => void,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [preview, setPreview] = useState<ProvisionPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);

  /** The config on screen is stale: it is dropped. */
  const discard = () => {
    setPreview(null);
    setConfirmed(false);
  };

  const generate = (next: ProvisionSettings) => {
    if (isM5Model(next.model, m5Model) && m5SettingsInvalid(next)) {
      return;
    }
    setLoading(true);
    discard();
    void axiosConfig.perform_post(
      auth,
      '/v1/device/provision/preview/',
      previewRequest(next, locationId, m5Model),
      (response) => {
        setPreview((response?.data || null) as ProvisionPreview | null);
        setLoading(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not generate config', error);
        setLoading(false);
      },
    );
  };

  const confirm = () => {
    if (!preview) {
      return;
    }
    setLoading(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/device/provision/confirm/',
      { signed: preview.signed },
      (response) => {
        const device = createdDevice(response?.data?.device, preview, locationId);
        setConfirmed(true);
        setLoading(false);
        showSuccessBar(enqueueSnackbar, `Device ${preview.device_hash} created.`);
        if (device) {
          onCreated(device);
        }
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not create device', error);
        setLoading(false);
      },
    );
  };

  return { preview, confirmed, loading, generate, confirm, discard };
};

export default useProvisionConfig;
