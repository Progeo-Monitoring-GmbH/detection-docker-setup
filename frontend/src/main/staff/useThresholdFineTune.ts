import { useCallback, useMemo, useState } from 'react';
import { type AuthContextType, useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { errorReason } from '../../components/ui/Snackbar.jsx';
import { useLatestRef } from '../../components/ui/useLatestRef';
import { useRequest } from '../../hooks/useRequest';
import {
  type ApplyResult,
  applyResultOf,
  type Change,
  countEntries,
  type FileInfo,
  type Filter,
  filterEntries,
  type FineTuneEntry,
  type Findings,
  findingsUrl,
  FTT_URL,
  pendingChanges,
  pickFile,
  thresholdsOf,
} from './thresholdFineTuneModel';

/** The error and the last apply result shown above the table. */
export const useFineTuneStatus = () => {
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const failed = (requestError: unknown) =>
    setError(errorReason(requestError) || 'Unknown error');
  return { error, setError, failed, result, setResult };
};
export type FineTuneStatus = ReturnType<typeof useFineTuneStatus>;

/** The picked thresholds (per entry key) and the selected rows. */
export const useFineTuneChoices = () => {
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const choose = useCallback((entry: FineTuneEntry, value: number) => {
    setChosen((current) => ({ ...current, [entry.key]: value }));
    // Moving the slider selects the row - "apply selected" takes it along.
    setSelected((current) =>
      current.has(entry.key) ? current : new Set(current).add(entry.key),
    );
  }, []);
  return {
    chosen,
    choose,
    selected,
    setSelected,
    resetChosen: () => setChosen({}),
    clearSelection: () => setSelected(new Set()),
  };
};
export type FineTuneChoices = ReturnType<typeof useFineTuneChoices>;

/** The findings files, newest first; the picked one stays while it exists. */
const useFineTuneFiles = (auth: AuthContextType, status: FineTuneStatus) => {
  const [file, setFile] = useState('');
  const {
    data: files,
    reload: loadFiles,
    setData: setFiles,
  } = useRequest<FileInfo[]>(FTT_URL, {
    auth,
    transform: (body) => (body?.files ?? []) as FileInfo[],
    onSuccess: (list) => setFile((current) => pickFile(current, list)),
    onError: (requestError) => {
      setFiles([]);
      status.failed(requestError);
    },
  });
  return { file, setFile, files, loadFiles };
};

/** Calls `onSwitch` in the render in which `file` changed (adjusted during render, no effect). */
const useOnFileSwitch = (file: string, onSwitch: () => void) => {
  const [seenFile, setSeenFile] = useState(file);
  if (seenFile !== file) {
    setSeenFile(file);
    onSwitch();
  }
};

/** The files and the findings of the picked one. */
export const useFineTuneSource = (
  status: FineTuneStatus,
  choices: FineTuneChoices,
) => {
  const auth = useAuth();
  const { file, setFile, files, loadFiles } = useFineTuneFiles(auth, status);
  // Findings of another file start without the choices made for the last
  // one; a reload of the same file keeps them.
  const [choicesStale, setChoicesStale] = useState(false);
  // Another file drops the last apply result and the error; useRequest
  // loads its findings.
  useOnFileSwitch(file, () => {
    status.setResult(null);
    if (file) {
      status.setError(null);
      setChoicesStale(true);
    }
  });

  const {
    data: findings,
    loading,
    reload: reloadFindings,
    setData: setFindings,
  } = useRequest<Findings>(file ? findingsUrl(file) : null, {
    auth,
    transform: (body) => body?.findings as Findings,
    onSuccess: () => {
      if (choicesStale) {
        setChoicesStale(false);
        choices.resetChosen();
        choices.clearSelection();
      }
    },
    onError: (requestError) => {
      setFindings(null);
      status.failed(requestError);
    },
  });
  // The same file again (after apply/remove, Reload): the choices stay.
  const loadFindings = () => {
    status.setError(null);
    return reloadFindings();
  };
  return { file, setFile, files, findings, loading, loadFiles, loadFindings };
};
type FineTuneSource = ReturnType<typeof useFineTuneSource>;

/** The filter and what it shows, the selected entries and their pending changes. */
export const useFineTuneRows = (
  findings: Findings | null,
  choices: FineTuneChoices,
) => {
  const { chosen, selected } = choices;
  const [filter, setFilter] = useState<Filter>('all');
  const entries = useMemo(() => findings?.locations ?? [], [findings]);
  const counts = useMemo(() => countEntries(entries), [entries]);
  const shown = useMemo(
    () => filterEntries(entries, filter),
    [entries, filter],
  );
  const selectedEntries = useMemo(
    () => entries.filter((entry) => selected.has(entry.key)),
    [entries, selected],
  );
  const changes = useMemo(
    () => pendingChanges(selectedEntries, chosen),
    [selectedEntries, chosen],
  );
  return { filter, setFilter, counts, shown, selectedEntries, changes };
};
export type FineTuneRows = ReturnType<typeof useFineTuneRows>;

/** POSTs `body`, resolving with the answer's body. */
const postJson = (auth: AuthContextType, url: string, body: unknown) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    void axiosConfig.perform_post(
      auth,
      url,
      body,
      (response) => resolve(response?.data ?? {}),
      reject,
    );
  });

/** The confirm dialogs and their requests: apply picked thresholds, remove entries from the file. */
export const useFineTuneMutations = (
  status: FineTuneStatus,
  choices: FineTuneChoices,
  source: FineTuneSource,
) => {
  const authRef = useLatestRef(useAuth());
  const [confirmApply, setConfirmApply] = useState<Change[] | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<FineTuneEntry[] | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const { findings } = source;

  // A failed request closes its dialog and shows the error.
  const run = async (request: () => Promise<unknown>, close: () => void) => {
    setBusy(true);
    try {
      await request();
    } catch (requestError) {
      close();
      status.failed(requestError);
    } finally {
      setBusy(false);
    }
  };
  const reloadChanged = () =>
    Promise.all([source.loadFindings(), source.loadFiles()]);

  const apply = async () => {
    if (!confirmApply || !findings) {
      return;
    }
    await run(
      async () => {
        const data = await postJson(
          authRef.current,
          `${findingsUrl(findings.file)}apply/`,
          { thresholds: thresholdsOf(confirmApply) },
        );
        status.setResult(applyResultOf(data));
        setConfirmApply(null);
        choices.clearSelection();
        choices.resetChosen();
        await reloadChanged();
      },
      () => setConfirmApply(null),
    );
  };

  const remove = async () => {
    if (!confirmRemove || !findings) {
      return;
    }
    await run(
      async () => {
        await postJson(
          authRef.current,
          `${findingsUrl(findings.file)}remove/`,
          { keys: confirmRemove.map((entry) => entry.key) },
        );
        setConfirmRemove(null);
        choices.clearSelection();
        await reloadChanged();
      },
      () => setConfirmRemove(null),
    );
  };

  return {
    busy,
    confirmApply,
    setConfirmApply,
    confirmRemove,
    setConfirmRemove,
    apply,
    remove,
  };
};
export type FineTuneMutations = ReturnType<typeof useFineTuneMutations>;
