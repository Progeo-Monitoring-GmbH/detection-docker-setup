import { useEffect, useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import {
  BoxArrowUpRight,
  ExclamationTriangleFill,
} from 'react-bootstrap-icons';
import DataTable, { type TableColumn } from 'react-data-table-component';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import { progeoTableStyles } from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import {
  adminUrl,
  formatDelta,
  formatOhm,
  historyUrl,
  type FactorySensorRow,
  type SiteMeasurement,
} from './factorySensors';
import { FactorySensorModal } from './FactorySensorModalFrame';
import { StatusBadge } from './FactorySensorStatus';
import './FactorySensorsView.css';

type Props = {
  sensor: FactorySensorRow;
  onHide: () => void;
};

/** The tag a site measurement read - marked when it isn't the sensor's. */
const TagCell = ({ row }: { row: SiteMeasurement }) => {
  const { t } = useTranslation();
  return (
    <span className={row.tag_passt_nicht ? 'text-danger' : undefined}>
      {row.tag_passt_nicht && (
        <ExclamationTriangleFill
          className="me-1"
          title={t('fs_tag_mismatch')}
        />
      )}
      {row.tag_uid ?? '–'}
    </span>
  );
};

/** The columns of the site measurements. */
const historyColumns = (
  t: TFunction,
  locale: string,
): TableColumn<SiteMeasurement>[] => [
  {
    id: 'zeit',
    name: t('fs_col_zeit'),
    grow: 1.4,
    cell: (row) => (
      <span
        className="fw-bold"
        {...repeatedTestId('factory-sensor-history-row', row.id)}
      >
        {formatDate(row.zeit)}
      </span>
    ),
  },
  {
    id: 'r_ohm',
    name: t('fs_col_r_ohm'),
    selector: (row) => formatOhm(row.r_ohm, locale),
  },
  {
    id: 'delta',
    name: t('fs_col_delta'),
    cell: (row) => (
      <span className="fw-bold">{formatDelta(row.delta_prozent, locale)}</span>
    ),
  },
  {
    id: 'status',
    name: t('fs_col_status'),
    cell: (row) => <StatusBadge status={row.status} />,
  },
  {
    id: 'r_status',
    name: t('fs_col_r_status'),
    selector: (row) => t(`fs_r_status_${row.r_status}`),
  },
  {
    id: 'tag',
    name: t('fs_col_tag_uid'),
    grow: 1.4,
    cell: (row) => <TagCell row={row} />,
  },
  { id: 'geraet', name: t('fs_col_geraet'), selector: (row) => row.geraet },
  {
    id: 'benutzer',
    name: t('fs_col_benutzer'),
    selector: (row) => row.benutzer ?? '–',
  },
];

/** The site measurements of a sensor - null while loading. */
const useSiteMeasurements = (sensorId: FactorySensorRow['id']) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [measurements, setMeasurements] = useState<SiteMeasurement[] | null>(
    null,
  );

  useEffect(() => {
    axiosConfig.perform_get(
      auth,
      historyUrl(sensorId),
      (response: { data: { messungen: SiteMeasurement[] } }) =>
        setMeasurements(response.data.messungen),
      (error: unknown) => {
        setMeasurements([]);
        showRequestError(enqueueSnackbar, t('fs_load_failed'), error);
      },
    );
  }, [auth, enqueueSnackbar, sensorId, t]);
  return measurements;
};

/** The sensor's factory values and the link to its admin page. */
const SensorFacts = ({ sensor }: { sensor: FactorySensorRow }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <dl className="fs-facts">
      <div>
        <dt>{t('fs_col_r_werk_ohm')}</dt>
        <dd className="fw-bold">{formatOhm(sensor.r_werk_ohm, locale)}</dd>
      </div>
      <div>
        <dt>{t('fs_col_band')}</dt>
        <dd className="fw-bold">{sensor.band ?? '–'}</dd>
      </div>
      <div>
        <dt>{t('fs_col_tag_uid')}</dt>
        <dd className="fw-bold">{sensor.tag_uid ?? '–'}</dd>
      </div>
      <div>
        <dt>{t('fs_col_gemessen_am')}</dt>
        <dd className="fw-bold">
          {sensor.gemessen_am ? formatDate(sensor.gemessen_am) : '–'}
        </dd>
      </div>
      <div className="fs-facts-link">
        <a href={adminUrl(sensor.id)} target="_blank" rel="noreferrer">
          {t('fs_admin_edit')} <BoxArrowUpRight size={11} />
        </a>
      </div>
    </dl>
  );
};

/** The site measurements of one factory sensor, newest first. */
const FactorySensorHistoryModal = ({ sensor, onHide }: Props) => {
  const { t, i18n } = useTranslation();
  const measurements = useSiteMeasurements(sensor.id);
  const locale = i18n.language;
  const columns = useMemo(() => historyColumns(t, locale), [locale, t]);

  return (
    <FactorySensorModal
      title={t('fs_history_title', {
        projekt: sensor.projekt,
        sensor: sensor.sensor,
      })}
      testId="factory-sensor-history"
      onHide={onHide}
    >
      <SensorFacts sensor={sensor} />
      {measurements === null ? (
        <Spinner size="sm" />
      ) : (
        <DataTable
          columns={columns}
          data={measurements}
          customStyles={progeoTableStyles}
          dense
          noDataComponent={
            <div className="progeo-table-empty">{t('fs_history_empty')}</div>
          }
        />
      )}
    </FactorySensorModal>
  );
};

export default FactorySensorHistoryModal;
