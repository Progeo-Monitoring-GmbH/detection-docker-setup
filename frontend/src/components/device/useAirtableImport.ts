import { useMemo, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showErrorBar, showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import type { AirtableSync } from './AirtableSyncPanel';

/** Account preselected for the new locations: the main account. */
const DEFAULT_IMPORT_ACCOUNT = 1;

const projectKey = (project: AirtableSync['available'][number]) => project.project_id;

/**
 * The sync result shown by AirtableSyncPanel, the selected projects and the
 * creation of their locations under the picked account.
 */
const useAirtableImport = (initial: AirtableSync, onLocationsChanged: () => void) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [airtable, setAirtable] = useState<AirtableSync>(initial);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // New locations go to the main account (pk 1) unless another one is picked.
  const [importAccount, setImportAccount] = useState(() =>
    initial.accounts.some((account) => account.id === DEFAULT_IMPORT_ACCOUNT) ? String(DEFAULT_IMPORT_ACCOUNT) : '',
  );
  const [importing, setImporting] = useState(false);

  // Selection is kept by project ID, so it survives sorting and the search;
  // "select all" (re)selects the rows the search shows.
  const selection = useMemo(() => ({ rowKey: projectKey, selected, onChange: setSelected }), [selected]);

  const importProjects = () => {
    if (!selected.size) {
      return;
    }
    if (!importAccount) {
      showErrorBar(enqueueSnackbar, 'Please select an account first.');
      return;
    }
    setImporting(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/device/provision/airtable/import/',
      { signed: airtable.signed, account: Number(importAccount), project_ids: Array.from(selected) },
      (response) => {
        const created = (response?.data?.created || []) as { project_id: number }[];
        const skipped = (response?.data?.skipped || []) as number[];
        const done = new Set([...created.map((location) => location.project_id), ...skipped]);
        setAirtable({ ...airtable, available: airtable.available.filter((project) => !done.has(project.project_id)) });
        setSelected(new Set());
        setImporting(false);
        showSuccessBar(
          enqueueSnackbar,
          `${created.length} location(s) created` + (skipped.length ? `, ${skipped.length} existed already.` : '.'),
        );
        onLocationsChanged();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not create locations', error);
        setImporting(false);
      },
    );
  };

  return { airtable, selected, selection, importAccount, setImportAccount, importing, importProjects };
};

export default useAirtableImport;
