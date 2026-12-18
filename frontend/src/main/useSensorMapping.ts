import { useCallback, useMemo, useState } from 'react';
import { useSnackbar } from 'notistack';
import type { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { useMutation } from '../hooks/useMutation';
import { useRequest } from '../hooks/useRequest';
import { asAnswer, draftChanges, type MappingDraft, type SensorMappingAnswer } from './sensorMapping';

type Auth = ReturnType<typeof useAuth>;

const URL = '/v1/status/measure_points/sensor_mapping/';

/** One device's sensor mapping: read (again on a new device or revision), the typed corrections, saved or reset. */
export const useSensorMapping = (
  auth: Auth,
  locationId: number,
  devices: { id: number; label: string }[],
  revision: number,
) => {
  const { enqueueSnackbar } = useSnackbar();
  const [deviceId, setDeviceId] = useState<number | null>(devices[0]?.id ?? null);
  const { busy: saving, run } = useMutation();
  const [draft, setDraft] = useState<MappingDraft>({});

  // Read again when the device or the revision changes; every answer drops the draft.
  const {
    data: answer,
    loading,
    setData: setAnswer,
  } = useRequest<SensorMappingAnswer | null>(
    deviceId == null ? null : `${URL}?location_id=${locationId}&device_id=${deviceId}`,
    {
      auth,
      transform: asAnswer,
      revision,
      onSuccess: () => setDraft({}),
      onError: (error) => showRequestError(enqueueSnackbar, 'The sensor mapping could not be read', error),
    },
  );

  const post = (body: Record<string, unknown>, message: string) =>
    void run(
      URL,
      { location_id: locationId, device_id: deviceId, ...body },
      {
        success: message,
        failure: 'The sensor mapping could not be saved',
        onSuccess: (response) => {
          setAnswer(asAnswer(response?.data));
          setDraft({});
        },
      },
    );

  const changes = useMemo(() => draftChanges(answer?.inputs ?? [], draft), [answer, draft]);
  const changeCount = Object.keys(changes).length;
  const setNumber = useCallback(
    (position: number, value: string) => setDraft((current) => ({ ...current, [position]: value })),
    [],
  );

  return {
    deviceId,
    setDeviceId,
    answer,
    loading,
    saving,
    draft,
    setNumber,
    changeCount,
    save: () => post({ changes }, `${changeCount} input(s) corrected - from now on`),
    reset: () => post({ reset: true }, 'The device counts by the formula again - from now on'),
  };
};

export type SensorMapping = ReturnType<typeof useSensorMapping>;
