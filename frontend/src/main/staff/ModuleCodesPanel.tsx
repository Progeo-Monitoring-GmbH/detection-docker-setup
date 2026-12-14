import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Spinner } from 'react-bootstrap';
import { QrCode } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import BoldTrans from '../../components/ui/kit/BoldTrans';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, { type SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import { MODULE_CODES_URL, type ModuleCode, type ModuleCodes, revokeCodeUrl } from '../manusensor/moduleAccess';
import ModuleCodeCreateModal from './ModuleCodeCreateModal';

const columns = (t: TFunction, onRevoke: (code: ModuleCode) => void): SearchableColumn<ModuleCode>[] => [
  {
    id: 'modul',
    name: t('mq_col_module'),
    selector: (row) => row.modul,
    cell: (row) => <strong>{row.modul}</strong>,
    sortable: true,
    width: '110px',
  },
  {
    id: 'benutzer',
    name: t('mq_col_user'),
    selector: (row) => row.benutzer ?? row.login,
    cell: (row) => (
      <div>
        <strong>{row.benutzer ?? row.login}</strong>
        {row.benutzer && row.benutzer !== row.login && <div className="staff-insights-subtitle">{row.login}</div>}
        {row.problem && (
          <div className="mq-problem" data-testid="module-codes-problem">
            {t(`mq_problem_${row.problem}`)}
          </div>
        )}
      </div>
    ),
    sortable: true,
    grow: 2,
  },
  {
    id: 'bezeichnung',
    name: t('mq_col_label'),
    selector: (row) => row.bezeichnung,
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'angelegt',
    name: t('mq_col_created'),
    selector: (row) => row.angelegt_am ?? '',
    format: (row) => `${formatDate(row.angelegt_am)}${row.angelegt_von ? ` · ${row.angelegt_von}` : ''}`,
    sortable: true,
    grow: 1.6,
  },
  {
    id: 'benutzt',
    name: t('mq_col_used'),
    selector: (row) => row.zuletzt_benutzt ?? '',
    format: (row) => (row.zuletzt_benutzt ? formatDate(row.zuletzt_benutzt) : '–'),
    sortable: true,
    grow: 1.2,
  },
  {
    id: 'action',
    name: '',
    ignoreRowClick: true,
    width: '130px',
    cell: (row) => (
      <PillButton
        label={t('mq_revoke')}
        variant="ghost"
        onClick={() => onRevoke(row)}
        testId="module-codes-revoke"
        testKey={String(row.id)}
      />
    ),
  },
];

/**
 * /staff/messmodule/: the QR codes of the measuring modules - one per module,
 * it logs its account in to /manusensor/ and reserves the module (backend
 * werk/module_access.py). Make one, print it, revoke a lost one.
 */
const ModuleCodesPanel = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<ModuleCodes | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ModuleCode | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    void axiosConfig.perform_get(
      auth,
      MODULE_CODES_URL,
      (response: { data: ModuleCodes }) => setData(response.data),
      (error: unknown) => showRequestError(enqueueSnackbar, t('mq_load_failed'), error),
    );
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    load();
  }, [load]);

  const revoke = () => {
    if (!revoking) {
      return;
    }
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      revokeCodeUrl(revoking.id),
      {},
      () => {
        setBusy(false);
        setRevoking(null);
        load();
      },
      (error: unknown) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('mq_revoke_failed'), error);
      },
    );
  };

  const tableColumns = useMemo(() => columns(t, setRevoking), [t]);

  return (
    <PanelCard
      title={t('mq_title')}
      testId="module-codes-panel"
      actions={
        <PillButton
          label={t('mq_create_title')}
          icon={<QrCode size={12} />}
          variant="accent"
          onClick={() => setCreating(true)}
          disabled={data === null}
          testId="module-codes-add"
        />
      }
    >
      <div className="staff-insights-subtitle mb-2">{t('mq_subtitle')}</div>
      {data === null ? (
        <Spinner size="sm" />
      ) : (
        <SearchableDataTable
          columns={tableColumns}
          data={data.codes}
          testId="module-codes-table"
          labels={{
            placeholder: t('fs_search'),
            count: (shown: number, total: number) => t('fs_search_count', { shown, total }),
            noMatches: t('fs_no_matches'),
          }}
          defaultSortFieldId="modul"
          mobileColumns={['modul', 'benutzer', 'action']}
          noDataComponent={<div className="progeo-table-empty">{t('mq_empty')}</div>}
        />
      )}
      {creating && data && (
        <ModuleCodeCreateModal candidates={data.benutzer} onHide={() => setCreating(false)} onCreated={load} />
      )}
      <ConfirmDialog
        show={revoking !== null}
        title={t('mq_revoke_title')}
        message={
          <BoldTrans
            i18nKey="mq_revoke_message"
            values={{ modul: revoking?.modul, benutzer: revoking?.benutzer ?? revoking?.login }}
          />
        }
        confirmLabel={t('mq_revoke')}
        cancelLabel={t('fs_cancel')}
        onConfirm={revoke}
        onCancel={() => setRevoking(null)}
        confirming={busy}
        testId="module-codes-revoke-dialog"
      />
    </PanelCard>
  );
};

export default ModuleCodesPanel;
