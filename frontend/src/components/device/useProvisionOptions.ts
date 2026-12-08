import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../ui/Snackbar.jsx';
import type { FirmwareBundle } from './firmwareBundle';
import {
  DEFAULT_M5_MODEL,
  asciiModel,
  type FlasherUser,
  type M5Defaults,
  type Option,
  type ProvisionLocation,
  type ProvisionSettings,
} from './deviceProvision';

/** What /v1/device/provision/locations/ offers: locations, models, pulldowns, bundles and defaults. */
type ProvisionOptions = {
  /** null while loading ([] after an error). */
  locations: ProvisionLocation[] | null;
  resistances: Option[];
  models: string[];
  bundles: FirmwareBundle[];
  m5Model: string;
  m5Defaults: M5Defaults | null;
  /** The location defaults of the Lua box (provision/locations): what leaving the M5 restores. */
  luaDefaults: Partial<ProvisionSettings>;
  firmwareFallback: string;
  /** The LUA Flasher module is on: confirm stores the device as a profile of the app. */
  flasherProfiles: boolean;
  /** Whom staff can give that profile (empty for anyone else). */
  flasherUsers: FlasherUser[];
};

/** defaults of the response: the Lua box's, and the M5's. */
type ServerDefaults = {
  sensors?: number | null;
  interval_sec?: number | null;
  pulldown_resistance?: number | null;
  firmware?: string | null;
  m5?: M5Defaults | null;
  /** A node server: the WiFi of its controller hotspot, which its devices join. */
  wifi_ssid?: string;
  wifi_pwd?: string;
};

type LocationsResponse = {
  locations?: ProvisionLocation[];
  pulldown_resistances?: Option[];
  models?: string[];
  firmware_bundles?: FirmwareBundle[];
  firmware_fallback?: string;
  m5_model?: string;
  defaults?: ServerDefaults;
  flasher_profiles?: boolean;
  flasher_users?: FlasherUser[];
};

/** The defaults of the response as settings ('' where the server sent none). */
const luaDefaultsOf = (
  defaults: ServerDefaults,
): Partial<ProvisionSettings> => ({
  sensors: String(defaults.sensors ?? ''),
  interval_sec: String(defaults.interval_sec ?? ''),
  pulldown_resistance: String(defaults.pulldown_resistance ?? ''),
});

/** The settings with the server's defaults (firmware always, the rest where sent). */
const withServerDefaults =
  (defaults: ServerDefaults) =>
  (current: ProvisionSettings): ProvisionSettings => ({
    ...current,
    firmware: String(defaults.firmware ?? ''),
    sensors: String(defaults.sensors ?? current.sensors),
    interval_sec: String(defaults.interval_sec ?? current.interval_sec),
    pulldown_resistance: String(
      defaults.pulldown_resistance ?? current.pulldown_resistance,
    ),
    wifi_ssid: defaults.wifi_ssid ?? current.wifi_ssid,
    wifi_pwd: defaults.wifi_pwd ?? current.wifi_pwd,
  });

/** A list of the response - [] where it is missing. */
const listOf = <T>(value: T[] | null | undefined): T[] => value || [];

const parseOptions = (data: LocationsResponse): ProvisionOptions => ({
  locations: listOf(data.locations),
  resistances: listOf(data.pulldown_resistances),
  models: listOf(data.models).map(asciiModel),
  bundles: listOf(data.firmware_bundles),
  firmwareFallback: String(data.firmware_fallback || ''),
  m5Model: asciiModel(String(data.m5_model || DEFAULT_M5_MODEL)),
  m5Defaults: data.defaults?.m5 || null,
  luaDefaults: luaDefaultsOf(data.defaults || {}),
  flasherProfiles: Boolean(data.flasher_profiles),
  flasherUsers: listOf(data.flasher_users),
});

const LOADING: ProvisionOptions = {
  locations: null,
  resistances: [],
  models: [],
  bundles: [],
  m5Model: DEFAULT_M5_MODEL,
  m5Defaults: null,
  luaDefaults: {},
  firmwareFallback: '',
  flasherProfiles: false,
  flasherUsers: [],
};

/** Loads the provisioning options once; the server's defaults go into `setSettings`. */
const useProvisionOptions = (
  setSettings: Dispatch<SetStateAction<ProvisionSettings>>,
): ProvisionOptions => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [options, setOptions] = useState<ProvisionOptions>(LOADING);

  useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      '/v1/device/provision/locations/',
      (response) => {
        const data: LocationsResponse = response?.data || {};
        setOptions(parseOptions(data));
        setSettings(withServerDefaults(data.defaults || {}));
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('provision_load_failed'), error);
        setOptions((current) => ({ ...current, locations: [] }));
      },
    );
    // Once - auth changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return options;
};

export default useProvisionOptions;
