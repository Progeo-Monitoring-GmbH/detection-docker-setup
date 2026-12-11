import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import {
  registerBody,
  sensorListBody,
  type AssignForm,
  type DraginoLimits,
  type DraginoSensor,
  type ImportState,
  type SensorListResult,
  type SensorType,
  type UnassignedSensor,
} from './draginoSensors';

const BASE = '/v1/dragino/';

type Answer = { data?: Record<string, unknown> };

const reasonOf = (error: unknown) => {
  const data = (error as { response?: { data?: { reason?: string } } })?.response?.data;
  return data?.reason ?? String(error);
};

/** The registered and the unassigned Dragino sensors, and the import's state. */
export const useDraginoSensors = () => {
  const auth = useAuth();
  const [sensors, setSensors] = useState<DraginoSensor[]>([]);
  const [unassigned, setUnassigned] = useState<UnassignedSensor[]>([]);
  const [importState, setImportState] = useState<ImportState | null>(null);
  const [limits, setLimits] = useState<DraginoLimits | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const get = useCallback(
    (path: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        void axiosConfig.perform_get(auth, `${BASE}${path}`, (response: Answer) => resolve(response?.data ?? {}), reject);
      }),
    [auth],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [registered, open, state] = await Promise.all([get('sensors/'), get('unassigned/'), get('import/')]);
      setSensors((registered.sensors ?? []) as DraginoSensor[]);
      setLimits((registered.limits ?? null) as DraginoLimits | null);
      setUnassigned((open.sensors ?? []) as UnassignedSensor[]);
      setImportState(state as ImportState);
    } catch (reason) {
      setError(reasonOf(reason));
    } finally {
      setLoading(false);
    }
  }, [get]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Register / assign a sensor; resolves with the server's reason on failure. */
  const register = useCallback(
    (form: AssignForm) =>
      new Promise<string | null>((resolve) => {
        void axiosConfig.perform_post(
          auth,
          `${BASE}sensors/`,
          registerBody(form),
          () => {
            resolve(null);
            void load();
          },
          (reason: unknown) => resolve(reasonOf(reason)),
        );
      }),
    [auth, load],
  );

  /** `newImei` replaces `oldImei` at its measuring point from `since` on
   * (`fields`: the new sensor's entry, if neither is registered yet). */
  const replace = useCallback(
    (oldImei: string, newImei: string, since: string, fields: Record<string, unknown> = {}) =>
      new Promise<string | null>((resolve) => {
        void axiosConfig.perform_post(
          auth,
          `${BASE}replace/`,
          { ...fields, old_imei: oldImei, new_imei: newImei.trim(), since },
          () => {
            resolve(null);
            void load();
          },
          (reason: unknown) => resolve(reasonOf(reason)),
        );
      }),
    [auth, load],
  );

  /** Preview (apply false) or register (apply true) a production list. */
  const uploadList = useCallback(
    (file: File, locationId: string, sensorType: SensorType, apply: boolean) =>
      new Promise<{ result?: SensorListResult; reason?: string }>((resolve) => {
        void axiosConfig.perform_post(
          auth,
          `${BASE}sensor-list/`,
          sensorListBody(file, locationId, sensorType, apply),
          (response: { data?: SensorListResult }) => {
            resolve({ result: response?.data });
            if (apply) {
              void load();
            }
          },
          (reason: unknown) => resolve({ reason: reasonOf(reason) }),
        );
      }),
    [auth, load],
  );

  return { sensors, unassigned, importState, limits, loading, error, reload: load, register, replace, uploadList };
};
