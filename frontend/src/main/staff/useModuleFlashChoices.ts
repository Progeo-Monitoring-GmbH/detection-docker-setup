import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError } from '../manusensor/manusensorApi';
import {
  type FirmwareBundles,
  type ModuleConfigs,
  LCD349_FIRMWARE_URL,
  MODULE_CONFIGS_URL,
} from './moduleFlashApi';

/** The configurations and firmware bundles to flash - the only active configuration and the default bundle preselected. */
export const useModuleFlashChoices = (onError: (message: string) => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [configs, setConfigs] = useState<ModuleConfigs | null>(null);
  const [firmware, setFirmware] = useState<FirmwareBundles | null>(null);
  const [configId, setConfigId] = useState<number | null>(null);
  const [bundleId, setBundleId] = useState<string | null>(null);

  useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      MODULE_CONFIGS_URL,
      (response: { data: ModuleConfigs }) => {
        setConfigs(response.data);
        const active = response.data.konfigurationen.filter((config) => !config.archiviert_am);
        setConfigId((old) => old ?? (active.length === 1 ? active[0].id : null));
      },
      (err: unknown) => onError(apiError(err)?.meldung ?? t('mf_load_failed')),
    );
    void axiosConfig.perform_get(
      auth,
      LCD349_FIRMWARE_URL,
      (response: { data: FirmwareBundles }) => {
        setFirmware(response.data);
        setBundleId((old) => old ?? response.data.vorgabe);
      },
      (err: unknown) => onError(apiError(err)?.meldung ?? t('mf_load_failed')),
    );
    // onError: a state setter (stable).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth, t]);

  const activeConfigs = configs?.konfigurationen.filter((config) => !config.archiviert_am) ?? [];
  const chosenConfig = activeConfigs.find((config) => config.id === configId);
  const chosenBundle = firmware?.bundles.find((bundle) => bundle.id === bundleId);

  return {
    configs,
    firmware,
    configId,
    setConfigId,
    bundleId,
    setBundleId,
    activeConfigs,
    chosenConfig,
    chosenBundle,
  };
};

export type ModuleFlashChoices = ReturnType<typeof useModuleFlashChoices>;
