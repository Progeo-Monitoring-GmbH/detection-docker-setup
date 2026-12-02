import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import axiosConfig from '../../axiosConfig';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import {
  CONFIG_PATH,
  type ConfigDevice,
  type DeviceConfigForm,
  initialForm,
  parseConfigContent,
  toLuaConfig,
} from './deviceConfigLua';

type SetForm = Dispatch<SetStateAction<DeviceConfigForm>>;

/**
 * The panel is mounted when "show device configuration" is clicked, so this
 * reads the file from the device on every open. The ref keeps StrictMode's
 * double effect run from asking the device twice.
 */
const useLoadOnOpen = (load: () => void) => {
  const autoLoaded = useRef(false);
  useEffect(() => {
    if (autoLoaded.current) {
      return;
    }
    autoLoaded.current = true;
    load();
    // Only on open - not when the device prop refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
};

/** Downloads/uploads config/device_config.lua; loads it once on open. */
const useConfigFile = (
  deviceId: number,
  locationId: number | string,
  setForm: SetForm,
) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  // `announce` is off for the automatic load on open: a success toast every
  // time the panel is expanded would be noise. Failures are always shown.
  const handleLoad = async (announce = true) => {
    try {
      setLoading(true);
      axiosConfig.updateToken();
      const response = await axiosConfig.holder.get(
        `/v1/device/${deviceId}/config/download/`,
        // location: device ids are only unique within one project database.
        { params: { path: CONFIG_PATH, location: locationId } },
      );
      setForm((previous) =>
        parseConfigContent(response?.data?.content || '', previous),
      );
      setLoaded(true);
      if (announce) {
        showSuccessBar(enqueueSnackbar, t('devcfg_loaded'));
      }
    } catch (error: any) {
      showRequestError(enqueueSnackbar, 'Could not load config', error);
    } finally {
      setLoading(false);
    }
  };

  useLoadOnOpen(() => void handleLoad(false));

  const uploadConfig = async (config: DeviceConfigForm) => {
    try {
      setSaving(true);
      axiosConfig.updateToken();
      // ?location=: device ids are only unique within one project database.
      await axiosConfig.holder.post(
        `/v1/device/${deviceId}/config/upload/?location=${locationId}`,
        {
          path: CONFIG_PATH,
          content: toLuaConfig(config),
        },
      );
      showSuccessBar(enqueueSnackbar, t('devcfg_saved'));
    } catch (error: any) {
      showRequestError(enqueueSnackbar, 'Could not save config', error);
    } finally {
      setSaving(false);
    }
  };

  return { loading, loaded, saving, setSaving, handleLoad, uploadConfig };
};

type ConfigFile = ReturnType<typeof useConfigFile>;

/** Saves a database field, then pushes the changed config to the device. */
const useStoredSettingChange = (
  form: DeviceConfigForm,
  setForm: SetForm,
  { loaded, setSaving, uploadConfig }: ConfigFile,
) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();

  return async (
    patch: Partial<DeviceConfigForm>,
    saveField: () => Promise<unknown>,
    onSaved: () => void,
  ) => {
    const previous = form;
    const next = { ...form, ...patch };
    setForm(next);
    try {
      setSaving(true);
      axiosConfig.updateToken();
      await saveField();
      onSaved();
    } catch (error: any) {
      setForm(previous);
      showRequestError(enqueueSnackbar, 'Could not save', error);
      return;
    } finally {
      setSaving(false);
    }
    if (loaded) {
      await uploadConfig(next);
    } else {
      showSuccessBar(enqueueSnackbar, t('devcfg_saved_not_sent'));
    }
  };
};

type UseDeviceConfigArgs = {
  device: ConfigDevice;
  locationId: number | string;
  peSwitched: boolean;
  /** Called after ProgeoDevice.pull_resistance was saved. */
  onPullResistanceSaved?: (value: number) => void;
  /** Called after ProgeoLocation.pe_geschaltet was saved. */
  onPeSwitchedSaved?: (value: boolean) => void;
};

/**
 * Form state of the device config panel: the config file on the device plus
 * the two settings that are also stored in the database.
 */
const useDeviceConfig = ({
  device,
  locationId,
  peSwitched,
  onPullResistanceSaved,
  onPeSwitchedSaved,
}: UseDeviceConfigArgs) => {
  const [form, setForm] = useState<DeviceConfigForm>(() =>
    initialForm(device, peSwitched),
  );
  const file = useConfigFile(device.id, locationId, setForm);
  const changeStoredSetting = useStoredSettingChange(form, setForm, file);

  const setField = (name: keyof DeviceConfigForm, value: string | number) =>
    setForm((previous) => ({ ...previous, [name]: value }));

  const changePullResistance = (value: number) =>
    changeStoredSetting(
      { measurement_pulldown_resistance: value },
      () =>
        axiosConfig.holder.patch(`/v1/device/${device.id}/`, {
          pull_resistance: value,
        }),
      () => onPullResistanceSaved?.(value),
    );

  const changePeSwitched = (value: boolean) =>
    changeStoredSetting(
      { measurement_protective_earth: value ? 1 : 0 },
      () =>
        axiosConfig.holder.patch(`/v1/location/${locationId}/`, {
          pe_geschaltet: value,
        }),
      () => onPeSwitchedSaved?.(value),
    );

  return {
    form,
    setField,
    loading: file.loading,
    saving: file.saving,
    busy: file.loading || file.saving,
    handleLoad: file.handleLoad,
    handleSave: () => file.uploadConfig(form),
    changePullResistance,
    changePeSwitched,
  };
};

export default useDeviceConfig;
