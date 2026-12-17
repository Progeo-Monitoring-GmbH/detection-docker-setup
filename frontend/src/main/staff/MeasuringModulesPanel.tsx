import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Spinner } from 'react-bootstrap';
import { Lightning, PencilSquare, PlusLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, { type SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import MeasuringModuleModal from './MeasuringModuleModal';
import ModuleFlashModal, { hasWebSerial } from './ModuleFlashModal';
import {
  MEASURING_MODULES_URL,
  type MeasuringModule,
  type MeasuringModules,
  formatBattery,
  moduleStatus,
} from './measuringModules';

const columns = (
  t: TFunction,
  language: string,
  onEdit: (module: MeasuringModule) => void,
): SearchableColumn<MeasuringModule>[] => [
  {
    id: 'modul',
    name: t('mm_col_module'),
    selector: (row) => row.modul,
    searchText: (row) => `${row.modul} ${row.name} ${row.notizen}`,
    cell: (row) => (
      <div>
        <strong>{row.modul}</strong>
        {row.name && <div className="staff-insights-subtitle">{row.name}</div>}
      </div>
    ),
    sortable: true,
    grow: 1.3,
  },
  {
    id: 'status',
    name: t('mm_col_status'),
    selector: (row) => moduleStatus(row),
    searchText: (row) => t(`mm_status_${moduleStatus(row)}`),
    cell: (row) => {
      const status = moduleStatus(row);
      return (
        <span className={`progeo-badge mm-status mm-status--${status}`} data-testid="measuring-modules-status">
          {t(`mm_status_${status}`)}
        </span>
      );
    },
    sortable: true,
    width: '130px',
  },
  {
    id: 'einsatz',
    name: t('mm_col_use'),
    selector: (row) => row.einsatz,
    searchText: (row) => `${row.einsatz ? t(`mm_use_${row.einsatz}`) : ''} ${row.hardware}`,
    cell: (row) => (
      <div>
        {row.einsatz ? t(`mm_use_${row.einsatz}`) : '–'}
        {row.hardware && <div className="staff-insights-subtitle">{row.hardware}</div>}
      </div>
    ),
    sortable: true,
    grow: 1.1,
  },
  {
    id: 'firmware',
    name: t('mm_col_firmware'),
    selector: (row) => row.firmware ?? '',
    cell: (row) => (
      <div>
        {row.firmware ?? '–'}
        <div className="staff-insights-subtitle">{formatBattery(row.akku_mv, language)}</div>
      </div>
    ),
    sortable: true,
    grow: 0.9,
  },
  {
    id: 'gesehen',
    name: t('mm_col_seen'),
    selector: (row) => row.zuletzt_gesehen ?? '',
    searchText: (row) => row.zuletzt_von,
    cell: (row) => (
      <div>
        {row.zuletzt_gesehen ? formatDate(row.zuletzt_gesehen) : '–'}
        {row.zuletzt_von && <div className="staff-insights-subtitle">{row.zuletzt_von}</div>}
      </div>
    ),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'messungen',
    name: t('mm_col_measurements'),
    selector: (row) => row.messungen,
    cell: (row) => (
      <div>
        <strong>{row.messungen}</strong>
        {row.letzte_messung && (
          <div className="staff-insights-subtitle">{formatDate(row.letzte_messung, 'date')}</div>
        )}
      </div>
    ),
    sortable: true,
    width: '120px',
  },
  {
    id: 'bei',
    name: t('mm_col_holder'),
    selector: (row) => row.verbunden_mit ?? row.qr_code_fuer ?? '',
    searchText: (row) => `${row.verbunden_mit ?? ''} ${row.qr_code_fuer ?? ''}`,
    cell: (row) => (
      <div>
        {row.verbunden_mit ? (
          <strong>{t('mm_held_by', { name: row.verbunden_mit })}</strong>
        ) : (
          t('mm_free')
        )}
        {row.qr_code_fuer && (
          <div className="staff-insights-subtitle">{t('mm_qr_for', { name: row.qr_code_fuer })}</div>
        )}
      </div>
    ),
    sortable: true,
    grow: 1.5,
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
        testId="measuring-modules-edit"
        testKey={row.modul}
      />
    ),
  },
];

/**
 * /staff/messmodule/: the inventory of the measuring modules (backend
 * werk/modules.py). The backend registers a module the first time it hears
 * of it; staff name it, note its hardware and use, add one before its first
 * use, and retire one. Every site measurement and production entry names its
 * module.
 */
const MeasuringModulesPanel = () => {
  const { t, i18n } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<MeasuringModules | null>(null);
  // undefined: closed, null: add one, a module: edit it.
  const [editing, setEditing] = useState<MeasuringModule | null | undefined>(undefined);
  const [flashing, setFlashing] = useState(false);
  const webSerial = hasWebSerial();

  const load = useCallback(() => {
    void axiosConfig.perform_get(
      auth,
      MEASURING_MODULES_URL,
      (response: { data: MeasuringModules }) => setData(response.data),
      (error: unknown) => showRequestError(enqueueSnackbar, t('mm_load_failed'), error),
    );
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    load();
  }, [load]);

  const tableColumns = useMemo(() => columns(t, i18n.language, setEditing), [t, i18n.language]);

  return (
    <PanelCard
      title={t('mm_title')}
      testId="measuring-modules-panel"
      actions={
        <>
          {webSerial && (
            <PillButton
              label={t('mf_open')}
              icon={<Lightning size={12} />}
              variant="surface"
              onClick={() => setFlashing(true)}
              disabled={data === null}
              testId="measuring-modules-flash"
            />
          )}
          <PillButton
            label={t('mm_create_title')}
            icon={<PlusLg size={12} />}
            variant="accent"
            onClick={() => setEditing(null)}
            disabled={data === null}
            testId="measuring-modules-add"
          />
        </>
      }
    >
      <div className="staff-insights-subtitle mb-2">{t('mm_subtitle')}</div>
      {!webSerial && (
        <div className="staff-insights-subtitle mb-2" data-testid="measuring-modules-no-serial">
          {t('mf_no_web_serial')}
        </div>
      )}
      {data === null ? (
        <Spinner size="sm" />
      ) : (
        <SearchableDataTable
          columns={tableColumns}
          data={data.module}
          testId="measuring-modules-table"
          labels={{
            placeholder: t('fs_search'),
            count: (shown: number, total: number) => t('fs_search_count', { shown, total }),
            noMatches: t('fs_no_matches'),
          }}
          defaultSortFieldId="modul"
          mobileColumns={['modul', 'status', 'action']}
          noDataComponent={<div className="progeo-table-empty">{t('mm_empty')}</div>}
        />
      )}
      {editing !== undefined && (
        <MeasuringModuleModal
          key={editing?.modul ?? 'neu'}
          module={editing}
          onHide={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            load();
          }}
        />
      )}
      {flashing && data && (
        <ModuleFlashModal modules={data.module} onHide={() => setFlashing(false)} onFlashed={load} />
      )}
    </PanelCard>
  );
};

export default MeasuringModulesPanel;
