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

type ChangeResult = { deleted?: number; created?: number; updated?: number };
type PostChange = (
  path: string,
  data: unknown,
  doneText: (result: ChangeResult) => string,
  errorText: string,
) => void;

/** The busy state and POSTs changing the location's measurements - `onChanged` after each. */
const useMeasurementChanges = (locationId: number, onChanged: () => void) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState(false);

  const postChange: PostChange = (path, data, doneText, errorText) => {
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/measurements/${path}/`,
      data,
      (response) => {
        showSuccessBar(enqueueSnackbar, doneText(response?.data ?? {}));
        setBusy(false);
        onChanged();
      },
      (error) => {
        showRequestError(enqueueSnackbar, errorText, error);
        setBusy(false);
      },
    );
  };

  return { busy, setBusy, postChange };
};

/** Importing a measurements file: read first, sent after the confirmation. */
const useMeasurementImport = (postChange: PostChange) => {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const importInputRef = useRef<HTMLInputElement>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);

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
    postChange(
      'import',
      payload,
      (result) =>
        t('anlegen_import_done', {
          created: result.created ?? 0,
          updated: result.updated ?? 0,
        }),
      'Could not import measurements',
    );
  };

  return {
    importInputRef,
    pendingImport,
    cancelImport: () => setPendingImport(null),
    readImport,
    importMeasurements,
  };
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
  const { busy, setBusy, postChange } = useMeasurementChanges(locationId, onChanged);
  const importTools = useMeasurementImport(postChange);
  // The confirmation of deleting every measurement (the import's: pendingImport).
  const [cleanOpen, setCleanOpen] = useState(false);

  const cleanMeasurements = () => {
    setCleanOpen(false);
    postChange(
      'clean',
      {},
      (result) => t('measurements_clean_done', { count: result.deleted ?? 0 }),
      'Could not delete measurements',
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

  return {
    busy,
    ...importTools,
    cleanOpen,
    setCleanOpen,
    cleanMeasurements,
    exportMeasurements,
  };
};

export type ClimateMeasurementTools = ReturnType<typeof useClimateMeasurementTools>;

export default useClimateMeasurementTools;
