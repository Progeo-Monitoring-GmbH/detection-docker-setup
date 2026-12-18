import { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import type { SettingChange } from './settingChanges';

const NONE: SettingChange[] = [];

/**
 * The location's setting changes (alarm threshold, pull resistance) for the
 * vertical lines of the Zeitreihe and the Analyse page - `deviceId`: only
 * that device's pull resistance changes (and the threshold's). Nothing for
 * the demo (it has no history) or while `locationId` is null. A failed
 * request leaves the plots without lines - no error toast: the lines are an
 * aid, the plot itself works without them.
 */
const useSettingChanges = (
  locationId: number | null | undefined,
  {
    demo = false,
    deviceId = null,
  }: { demo?: boolean; deviceId?: number | null } = {},
): SettingChange[] => {
  const auth = useAuth();
  const [loaded, setLoaded] = useState<{
    key: string;
    changes: SettingChange[];
  } | null>(null);
  const key =
    locationId == null || demo ? null : `${locationId}:${deviceId ?? ''}`;

  useEffect(() => {
    if (key == null || locationId == null) {
      return;
    }
    let current = true;
    const device = deviceId != null ? `?device=${deviceId}` : '';
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${locationId}/setting-changes/${device}`,
      (response) => {
        if (current) {
          const changes = (response?.data?.changes ?? []) as SettingChange[];
          setLoaded({ key, changes });
        }
      },
      () => {
        if (current) {
          setLoaded({ key, changes: NONE });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [auth, deviceId, key, locationId]);

  return loaded != null && loaded.key === key ? loaded.changes : NONE;
};

export default useSettingChanges;
