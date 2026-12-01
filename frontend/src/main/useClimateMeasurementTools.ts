import { useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { downloadBlob } from '../download';
import { showErrorBar, showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { readJsonFile } from '../readJsonFile';

/** An import file read and waiting for its confirmation. */
type PendingImport = { file: string; rows: number; payload: unknown };

/** The rows of an import file: its `data` list, or the file itself when it is one. */
const importRowCount = (payload: unknown) => {
  const rows =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as { data?: unknown }).data
      : payload;
  return Array.isArray(rows) ? rows.length : 0;
};

/**
 * Superuser tools on every measurement of a location: export, import (after
 * its confirmation) and "delete all" (after its confirmation) - `onChanged`
 * reloads the charts afterwards.
 */
const useClimateMeasurementTools = (locationId: number, onChanged: () => void) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const importInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // The confirmations: deleting every measurement, importing a read file.
  const [cleanOpen, setCleanOpen] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);

  const cleanMeasurements = () => {
    setCleanOpen(false);
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/measurements/clean/`,
      {},
      (response) => {
        showSuccessBar(
          enqueueSnackbar,
          t('measurements_clean_done', { count: response?.data?.deleted ?? 0 }),
        );
        setBusy(false);
        onChanged();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not delete measurements', error);
        setBusy(false);
      },
    );
  };

  const exportMeasurements = () => {
    setBusy(true);
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${locationId}/measurements/export/`,
      (response) => {
        downloadBlob(
          new Blob([response.data], { type: 'application/json' }),
          `measurements_location_${locationId}.json`,
        );
        setBusy(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not export measurements', error);
        setBusy(false);
      },
      { responseType: 'blob' },
    );
  };

  /** Reads the picked file - the import is sent only after the confirmation. */
  const readImport = (files: FileList | null) =>
    readJsonFile(
      files,
      (payload, file) => setPendingImport({ file, rows: importRowCount(payload), payload }),
      () => showErrorBar(enqueueSnackbar, 'File is not valid JSON'),
    );

  const importMeasurements = () => {
    if (!pendingImport) {
      return;
    }
    const { payload } = pendingImport;
    setPendingImport(null);
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/measurements/import/`,
      payload,
      (response) => {
        showSuccessBar(
          enqueueSnackbar,
          t('anlegen_import_done', {
            created: response?.data?.created ?? 0,
            updated: response?.data?.updated ?? 0,
          }),
        );
        setBusy(false);
        onChanged();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not import measurements', error);
        setBusy(false);
      },
    );
  };

  return {
    busy,
    importInputRef,
    cleanOpen,
    setCleanOpen,
    pendingImport,
    cancelImport: () => setPendingImport(null),
    cleanMeasurements,
    exportMeasurements,
    readImport,
    importMeasurements,
  };
};

export type ClimateMeasurementTools = ReturnType<typeof useClimateMeasurementTools>;

export default useClimateMeasurementTools;
