import { useCallback, useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import axiosConfig from '../../axiosConfig';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import { type LegacyConfig, type LegacyForm, toForm } from './legacyGprsConfig';

type Setters = {
  setConfig: Dispatch<SetStateAction<LegacyConfig | null>>;
  setForm: Dispatch<SetStateAction<LegacyForm | null>>;
};

const applyTo =
  ({ setConfig, setForm }: Setters) =>
  (data: LegacyConfig) => {
    setConfig(data);
    setForm(toForm(data.values));
  };

/** Fetches the config on open (and for another device); `load` reloads it. */
const useLegacyConfigLoad = (
  url: string,
  locationId: number | string,
  setters: Setters,
) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const { setConfig, setForm } = setters;

  const fetchConfig = useCallback(() => {
    axiosConfig.updateToken();
    return axiosConfig.holder.get(url, { params: { location: locationId } });
  }, [url, locationId]);

  // On open, and for another device - an answer for the previous one is dropped.
  useEffect(() => {
    let current = true;
    fetchConfig().then(
      (response) => {
        if (current) {
          const data = response.data as LegacyConfig;
          setConfig(data);
          setForm(toForm(data.values));
        }
      },
      (error) =>
        current &&
        showRequestError(enqueueSnackbar, t('legacycfg_load_failed'), error),
    );
    return () => {
      current = false;
    };
  }, [fetchConfig, enqueueSnackbar, t, setConfig, setForm]);

  // The reload button.
  return async () => {
    try {
      applyTo(setters)((await fetchConfig()).data as LegacyConfig);
    } catch (error: any) {
      showRequestError(enqueueSnackbar, t('legacycfg_load_failed'), error);
    }
  };
};

/** Sends the changed values; the answer is the new config. */
const useLegacyConfigSave = (
  url: string,
  locationId: number | string,
  setters: Setters,
) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);

  const save = async (changes: Record<string, number | boolean>) => {
    try {
      setSaving(true);
      axiosConfig.updateToken();
      // Refused values come back as 400 with a reason (shown by the catch).
      const response = await axiosConfig.holder.post(
        `${url}?location=${locationId}`,
        changes,
      );
      applyTo(setters)(response.data as LegacyConfig);
      showSuccessBar(enqueueSnackbar, t('legacycfg_saved'));
    } catch (error: any) {
      showRequestError(enqueueSnackbar, t('legacycfg_save_failed'), error);
    } finally {
      setSaving(false);
    }
  };

  return { saving, save };
};

/** Loads and saves the config of a legacy GPRS controller. */
const useLegacyGprsConfig = (deviceId: number, locationId: number | string) => {
  const [config, setConfig] = useState<LegacyConfig | null>(null);
  const [form, setForm] = useState<LegacyForm | null>(null);
  const url = `/v1/device/${deviceId}/legacy-config/`;
  const setters = { setConfig, setForm };
  const load = useLegacyConfigLoad(url, locationId, setters);
  const { saving, save } = useLegacyConfigSave(url, locationId, setters);

  const setField = <K extends keyof LegacyForm>(
    name: K,
    value: LegacyForm[K],
  ) =>
    setForm((previous) =>
      previous ? { ...previous, [name]: value } : previous,
    );

  return { config, form, saving, load, save, setField };
};

export default useLegacyGprsConfig;
