import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import {
  fieldOfError,
  parseSensorCsv,
  SENSORS_URL,
  type FactorySensorInput,
} from './factorySensors';
import {
  draftComplete,
  draftRow,
  EMPTY,
  type Draft,
  type Field,
  type Mode,
} from './factorySensorDraft';

/** The server's refusal - with the row and field it names, if any. */
type ServerError = {
  message: string;
  index: number | null;
  field: string | null;
};

/** Sends the rows (all or none) and keeps the server's refusal. */
const useCreateFactorySensors = (
  rows: FactorySensorInput[],
  onCreated: () => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ServerError | null>(null);

  const send = () => {
    setSaving(true);
    setError(null);
    axiosConfig.perform_post(
      auth,
      SENSORS_URL,
      { sensoren: rows },
      (response: { data: { angelegt: number; aktualisiert: number } }) => {
        setSaving(false);
        enqueueSnackbar(t('fs_saved', response.data), { variant: 'success' });
        onCreated();
      },
      (failure: {
        response?: { data?: { meldung?: string; feld?: string } };
        message?: string;
      }) => {
        setSaving(false);
        const data = failure?.response?.data;
        setError({
          message: data?.meldung || failure?.message || t('fs_save_failed'),
          ...fieldOfError(data?.feld),
        });
      },
    );
  };

  return { saving, error, setError, send };
};

/**
 * The create dialog's state: one sensor's form or the pasted CSV (parsed),
 * what can be sent, and which field the server refused. Any edit clears the
 * refusal.
 */
export const useFactorySensorForm = (
  prefill: Partial<Pick<Draft, 'projekt' | 'sensor'>> | undefined,
  onCreated: () => void,
) => {
  const [mode, setMode] = useState<Mode>('single');
  const [draft, setDraft] = useState<Draft>({ ...EMPTY, ...prefill });
  const [csv, setCsv] = useState('');

  const parsed = useMemo(() => parseSensorCsv(csv), [csv]);
  const rows = mode === 'single' ? [draftRow(draft)] : parsed.rows;
  const { saving, error, setError, send } = useCreateFactorySensors(
    rows,
    onCreated,
  );
  const canSend =
    !saving &&
    (mode === 'single'
      ? draftComplete(draft)
      : parsed.rows.length > 0 && parsed.errors.length === 0);

  const selectMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };
  const change = (field: Field, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setError(null);
  };
  const changeCsv = (value: string) => {
    setCsv(value);
    setError(null);
  };
  const invalid = (field: Field) =>
    mode === 'single' && error?.index === 0 && error.field === field;
  // The message the form shows at a refused field.
  const fieldError = (field: Field) =>
    error && invalid(field) ? error.message : null;

  return {
    mode,
    selectMode,
    draft,
    change,
    csv,
    changeCsv,
    parsed,
    saving,
    error,
    send,
    canSend,
    invalid,
    fieldError,
  };
};
