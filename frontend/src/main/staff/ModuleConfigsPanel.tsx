import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Spinner } from 'react-bootstrap';
import { PencilSquare, PlusLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, { type SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import ModuleConfigModal from './ModuleConfigModal';
import { MODULE_CONFIGS_URL, type ModuleConfig, type ModuleConfigs } from './moduleFlashApi';

const columns = (t: TFunction, onEdit: (config: ModuleConfig) => void): SearchableColumn<ModuleConfig>[] => [
  {
    id: 'name',
    name: t('mc_col_name'),
    selector: (row) => row.name,
    searchText: (row) => `${row.name} ${row.notizen}`,
    cell: (row) => (
      <div>
        <strong>{row.name}</strong>
        {row.archiviert_am && (
          <span className="progeo-badge mm-status mm-status--ausgemustert ms-2" data-testid="module-configs-archived">
            {t('mc_archived')}
          </span>
        )}
        {row.notizen && <div className="staff-insights-subtitle">{row.notizen}</div>}
      </div>
    ),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'einsatz',
    name: t('mm_col_use'),
    selector: (row) => row.einsatz,
    cell: (row) => (row.einsatz ? t(`mm_use_${row.einsatz}`) : '–'),
    sortable: true,
    width: '120px',
  },
  {
    id: 'wlan',
    name: t('mc_col_networks'),
    selector: (row) => row.wlan.length,
    searchText: (row) => row.wlan.map((network) => network.ssid).join(' '),
    cell: (row) => row.wlan.map((network) => network.ssid).join(', ') || '–',
    grow: 1.6,
  },
  {
    id: 'version',
    name: t('mc_col_version'),
    selector: (row) => row.version,
    cell: (row) => (
      <div>
        v{row.version}
        {row.geaendert_am && (
          <div className="staff-insights-subtitle">
            {formatDate(row.geaendert_am, 'date')}
            {row.geaendert_von ? ` · ${row.geaendert_von}` : ''}
          </div>
        )}
      </div>
    ),
    sortable: true,
    grow: 1.1,
  },
  {
    id: 'module',
    name: t('mc_col_modules'),
    selector: (row) => row.module,
    sortable: true,
    width: '110px',
  },
  {
    id: 'action',
    name: '',
    ignoreRowClick: true,
    width: '160px',
    cell: (row) => (
      <PillButton
        label={t('mm_edit')}
        icon={<PencilSquare size={12} />}
        variant="ghost"
        onClick={() => onEdit(row)}
        testId="module-configs-edit"
        testKey={String(row.id)}
      />
    ),
  },
];

/**
 * /staff/messmodule/: the configurations the display measuring modules
 * (ESP32S3_LCD349_Rx) are flashed with (backend werk/module_configs.py) -
 * networks and use. Each flashed module gets its own upload token on top.
 */
const ModuleConfigsPanel = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<ModuleConfigs | null>(null);
  // undefined: closed, null: add one, a configuration: edit it.
  const [editing, setEditing] = useState<ModuleConfig | null | undefined>(undefined);

  const load = useCallback(() => {
    void axiosConfig.perform_get(
      auth,
      MODULE_CONFIGS_URL,
      (response: { data: ModuleConfigs }) => setData(response.data),
      (error: unknown) => showRequestError(enqueueSnackbar, t('mc_load_failed'), error),
    );
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    load();
  }, [load]);

  const tableColumns = useMemo(() => columns(t, setEditing), [t]);

  return (
    <PanelCard
      title={t('mc_title')}
      testId="module-configs-panel"
      actions={
        <PillButton
          label={t('mc_create_title')}
          icon={<PlusLg size={12} />}
          variant="accent"
          onClick={() => setEditing(null)}
          disabled={data === null}
          testId="module-configs-add"
        />
      }
    >
      <div className="staff-insights-subtitle mb-2">{t('mc_subtitle')}</div>
      {data === null ? (
        <Spinner size="sm" />
      ) : (
        <SearchableDataTable
          columns={tableColumns}
          data={data.konfigurationen}
          testId="module-configs-table"
          labels={{
            placeholder: t('fs_search'),
            count: (shown: number, total: number) => t('fs_search_count', { shown, total }),
            noMatches: t('fs_no_matches'),
          }}
          defaultSortFieldId="name"
          mobileColumns={['name', 'version', 'action']}
          noDataComponent={<div className="progeo-table-empty">{t('mc_empty')}</div>}
        />
      )}
      {editing !== undefined && (
        <ModuleConfigModal
          key={editing?.id ?? 'neu'}
          config={editing}
          onHide={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            load();
          }}
        />
      )}
    </PanelCard>
  );
};

export default ModuleConfigsPanel;
