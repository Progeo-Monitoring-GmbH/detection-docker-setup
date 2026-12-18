import { useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { asAnswer, coverage, type DeviceInputsAnswer, draftsFrom, type InputsDraft, isDirty, savePayload } from './deviceInputs';

const URL = '/v1/status/measure_points/device_inputs/';

/** The location's device inputs (measure_points/device_inputs): loaded, edited as drafts, saved. */
export const useDeviceInputs = (locationId: number, reloadKey: number, onSaved?: () => void) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [answer, setAnswer] = useState<DeviceInputsAnswer | null>(null);
  const [drafts, setDrafts] = useState<InputsDraft[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const show = (data: unknown) => {
    const loaded = asAnswer(data);
    setAnswer(loaded);
    setDrafts(loaded ? draftsFrom(loaded) : []);
  };

  useEffect(() => {
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      `${URL}?location_id=${locationId}`,
      (response) => {
        show(response?.data);
        setLoading(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not load the device inputs', error);
        setLoading(false);
      },
    );
    // auth changes with the path - the location and reloads decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId, reloadKey]);

  const sensors = answer?.sensors ?? [];
  const { missing, doubled } = coverage(drafts, sensors);
  const dirty = isDirty(drafts, answer);

  const save = () => {
    setSaving(true);
    void axiosConfig.perform_post(
      auth,
      URL,
      savePayload(locationId, drafts),
      (response) => {
        show(response?.data);
        setSaving(false);
        showSuccessBar(enqueueSnackbar,
          `Device inputs saved - ${Number(response?.data?.connected ?? 0)} measure point(s) on their devices.`);
        onSaved?.();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not save the device inputs', error);
        setSaving(false);
      },
    );
  };

  return { answer, drafts, setDrafts, loading, saving, sensors, missing, doubled, dirty, save };
};

export type DeviceInputs = ReturnType<typeof useDeviceInputs>;
