import { useMemo, useState } from 'react';
import { Alert, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, { progeoTableStyles } from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import { emptyForm, formOf, type AssignForm } from './draginoSensors';
import DraginoSensorListModal from './DraginoSensorListModal';
import { AssignModal, sensorColumns, unassignedColumns } from './DraginoSensorsParts';
import { useDraginoSensors } from './useDraginoSensors';
import './DraginoSensors.css';

/**
 * Staff: the Dragino NB-IoT sensors of all projects (smartex io point
 * sensors, dm-Dragino) - the registry that routes every IMEI to its
 * measuring point, and the IMEIs that sent without being registered (their
 * data is kept; assigning them moves it to the measuring point). Data:
 * /v1/dragino/ (helper/dragino_registry.py, helper/dragino_ingest.py).
 * ?location=<id>&list=1 opens the production list import for a location
 * (linked from the device overview).
 */
const DraginoSensorsView = () => {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { sensors, unassigned, importState, limits, loading, error, reload, register, replace, uploadList } =
    useDraginoSensors();
  const [form, setForm] = useState<AssignForm | null>(null);
  // The form is a registered sensor's (row click): it can be swapped too.
  const [editing, setEditing] = useState(false);
  const openForm = (next: AssignForm, registered = false) => {
    setForm(next);
    setEditing(registered);
  };
  const [listOpen, setListOpen] = useState(params.get('list') === '1');
  const registeredColumns = useMemo(() => sensorColumns(t), [t]);
  const openColumns = useMemo(
    () =>
      unassignedColumns(t, (imei) => {
        setForm(emptyForm(imei));
        setEditing(false);
      }),
    [t],
  );
  const report = importState?.last_report;

  return (
    <div className="dragino-page" data-testid="page-dragino-sensors">
      <div className="dragino-head">
        <h4 className="mb-0">{t('dragino_title')}</h4>
        <span className="small text-muted" data-testid="dragino-import-state">
          {importState?.enabled
            ? t('dragino_import_on', {
                date: importState.last_run ? formatDate(importState.last_run) : '–',
                stored: report?.stored ?? 0,
              })
            : t('dragino_import_off')}
        </span>
        <div className="dragino-head-actions">
          <PillButton label={t('dragino_list_open')} onClick={() => setListOpen(true)} testId="dragino-list-open" />
          <PillButton label={t('dragino_new')} onClick={() => openForm(emptyForm())} testId="dragino-new" />
          <PillButton
            label={loading ? <Spinner size="sm" /> : t('dragino_reload')}
            onClick={() => void reload()}
            disabled={loading}
            testId="dragino-reload"
          />
        </div>
      </div>
      {error && (
        <Alert variant="danger" className="small" data-testid="dragino-error">
          {error}
        </Alert>
      )}

      <PanelCard title={t('dragino_unassigned_title', { count: unassigned.length })} testId="dragino-unassigned">
        <p className="small text-muted">{t('dragino_unassigned_hint')}</p>
        <SearchableDataTable
          columns={openColumns}
          data={unassigned}
          keyField="imei"
          customStyles={progeoTableStyles}
          defaultSortFieldId={3}
          defaultSortAsc={false}
          pagination
          paginationPerPage={10}
          testId="dragino-unassigned-table"
          noDataComponent={<div className="p-3 small text-muted">{t('dragino_unassigned_empty')}</div>}
        />
      </PanelCard>

      <PanelCard title={t('dragino_registered_title', { count: sensors.length })} testId="dragino-registered">
        {limits && (
          <p className="small text-muted" data-testid="dragino-limits">
            {t('dragino_limits', {
              wet: limits.wet_threshold_ma,
              battery: limits.battery_low_v.toFixed(2),
              hint: limits.silent_hint_hours,
              alarm: limits.silent_alarm_hours,
            })}
          </p>
        )}
        <SearchableDataTable
          columns={registeredColumns}
          data={sensors}
          keyField="imei"
          customStyles={progeoTableStyles}
          pagination
          paginationPerPage={25}
          pointerOnHover
          onRowClicked={(row) => openForm(formOf(row), true)}
          testId="dragino-registered-table"
          noDataComponent={<div className="p-3 small text-muted">{t('dragino_registered_empty')}</div>}
        />
      </PanelCard>

      <AssignModal
        form={form}
        onChange={setForm}
        onHide={() => setForm(null)}
        onSave={register}
        onReplace={editing ? replace : undefined}
        defaultWet={limits?.wet_threshold_ma}
      />
      {listOpen && (
        <DraginoSensorListModal
          show
          initialLocation={params.get('location') ?? ''}
          onHide={() => setListOpen(false)}
          upload={uploadList}
          replace={replace}
        />
      )}
    </div>
  );
};

export default DraginoSensorsView;
