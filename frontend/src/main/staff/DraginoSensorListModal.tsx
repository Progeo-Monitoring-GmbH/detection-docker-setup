import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, {
  progeoTableStyles,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import {
  applicableRows,
  LIST_FILE_TYPES,
  LIST_STATUSES,
  swapFields,
  swapPairs,
  type ListRowStatus,
  type SensorListResult,
  type SensorListRow,
  type SensorType,
} from './draginoSensors';

const BADGE: Record<ListRowStatus, string> = {
  new: 'success',
  changed: 'primary',
  unchanged: 'secondary',
  conflict: 'warning',
  invalid: 'danger',
};

const ohm = (value: number | null) => (value == null ? '–' : `${value.toLocaleString('de-DE')} Ω`);

const listColumns = (t: TFunction): SearchableColumn<SensorListRow>[] => [
  {
    name: t('dragino_list_col_row'),
    selector: (row) => row.row,
    sortable: true,
    width: '70px',
    cell: (row) => <span className="small text-muted">{row.row}</span>,
  },
  {
    name: t('dragino_col_sensor'),
    selector: (row) => row.label ?? row.imei,
    sortable: true,
    grow: 2,
    cell: (row) => (
      <div className="small">
        <div className="fw-bold">{row.label ?? '–'}</div>
        <code className="text-muted">{row.imei}</code>
      </div>
    ),
    searchText: (row) => `${row.label ?? ''} ${row.imei} ${row.iccid ?? ''}`,
  },
  {
    name: t('dragino_list_col_point'),
    selector: (row) => row.measure_point ?? 0,
    sortable: true,
    width: '80px',
    cell: (row) => <strong className="small">{row.measure_point ?? '–'}</strong>,
  },
  {
    name: t('dragino_list_col_divider'),
    selector: (row) => row.divider_ohm ?? 0,
    sortable: true,
    cell: (row) => (
      <span className="small">
        {ohm(row.divider_ohm)}
        {row.divider_real_ohm != null && <span className="text-muted"> ({ohm(row.divider_real_ohm)})</span>}
      </span>
    ),
  },
  {
    name: t('dragino_col_firmware'),
    selector: (row) => row.firmware ?? '',
    sortable: true,
    width: '90px',
    cell: (row) => <span className="small">{row.firmware ?? '–'}</span>,
  },
  {
    name: t('dragino_col_state'),
    selector: (row) => LIST_STATUSES.indexOf(row.status),
    sortable: true,
    grow: 3,
    cell: (row) => (
      <div className="small dragino-list-status">
        <Badge bg={BADGE[row.status]} {...repeatedTestId('dragino-list-status', row.imei)}>
          {t(`dragino_list_status_${row.status}`)}
        </Badge>
        {row.changes.length > 0 && <span className="text-muted"> {row.changes.join(', ')}</span>}
        {row.reason && <div className="text-danger">{row.reason}</div>}
        {row.note && <div className="text-muted">{row.note}</div>}
        {row.unassigned_packets > 0 && (
          <div className="text-muted">{t('dragino_list_sent_before', { count: row.unassigned_packets })}</div>
        )}
      </div>
    ),
    searchText: (row) => `${row.status} ${row.reason ?? ''}`,
  },
];

type UploadList = (
  file: File,
  locationId: string,
  sensorType: SensorType,
  apply: boolean,
) => Promise<{ result?: SensorListResult; reason?: string }>;

type Replace = (oldImei: string, newImei: string, since: string, fields?: Record<string, unknown>) => Promise<string | null>;

type Props = {
  show: boolean;
  initialLocation?: string;
  onHide: () => void;
  upload: UploadList;
  replace: Replace;
};

/** Two rows on one measuring point: which is the new sensor, since when. */
const SwapPair = ({
  pair,
  locationId,
  replace,
  onDone,
}: {
  pair: readonly [SensorListRow, SensorListRow];
  locationId: number;
  replace: Replace;
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  const [newIndex, setNewIndex] = useState(0);
  const [since, setSince] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const newRow = pair[newIndex];
  const oldRow = pair[1 - newIndex];
  const save = async () => {
    setSaving(true);
    setError(null);
    const reason = await replace(oldRow.imei, newRow.imei, since, swapFields(newRow, locationId));
    setSaving(false);
    if (reason) {
      setError(reason);
    } else {
      onDone();
    }
  };
  return (
    <div className="dragino-swap small" {...repeatedTestId('dragino-list-swap', String(pair[0].row))}>
      <strong>{t('dragino_list_swap_point', { point: pair[0].measure_point })}</strong>
      <Form.Select
        size="sm"
        value={newIndex}
        onChange={(event) => setNewIndex(Number(event.target.value))}
        aria-label={t('dragino_list_swap_new')}
        data-testid="dragino-list-swap-new"
      >
        {pair.map((row, index) => (
          <option key={row.imei} value={index}>
            {t('dragino_list_swap_option', { label: row.label ?? row.imei, row: row.row })}
          </option>
        ))}
      </Form.Select>
      <Form.Control
        size="sm"
        type="date"
        value={since}
        onChange={(event) => setSince(event.target.value)}
        aria-label={t('dragino_replace_since')}
        data-testid="dragino-list-swap-since"
      />
      <Button size="sm" variant="outline-warning" onClick={() => void save()} disabled={saving || !since} data-testid="dragino-list-swap-save">
        {saving ? <Spinner size="sm" /> : t('dragino_replace_save')}
      </Button>
      {error && <div className="text-danger dragino-swap-error">{error}</div>}
    </div>
  );
};

/**
 * Register a project's sensors from the production list "Nummerierung
 * Smartex IO Punktsensoren-<project>.xlsx": preview per row, then the new
 * and changed rows (POST /v1/dragino/sensor-list/). The PW column is
 * ignored by the server.
 */
const DraginoSensorListModal = ({ show, initialLocation = '', onHide, upload, replace }: Props) => {
  const { t } = useTranslation();
  const [locationId, setLocationId] = useState(initialLocation);
  const [sensorType, setSensorType] = useState<SensorType>('io_point');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<SensorListResult | null>(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const columns = useMemo(() => listColumns(t), [t]);

  // A changed input makes the preview stale.
  const changed = () => {
    setResult(null);
    setApplied(null);
    setError(null);
  };

  const send = async (apply: boolean) => {
    if (!file) {
      return;
    }
    setBusy(true);
    setError(null);
    const answer = await upload(file, locationId, sensorType, apply);
    setBusy(false);
    if (answer.reason || !answer.result) {
      setError(answer.reason ?? '?');
      return;
    }
    setResult(answer.result);
    if (apply) {
      setApplied(answer.result.applied?.registered.length ?? 0);
    }
  };

  const ready = Boolean(file) && locationId.trim() !== '';
  const toApply = applicableRows(result);

  return (
    <Modal show={show} onHide={onHide} dialogClassName="dragino-modal dragino-list-modal" data-testid="dragino-list-modal">
      <Modal.Header closeButton>
        <Modal.Title as="h5">{t('dragino_list_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="dragino-list-body">
        <p className="small text-muted mb-0">{t('dragino_list_hint')}</p>
        <div className="dragino-form">
          <Form.Group controlId="dragino-list-location" className="dragino-field">
            <Form.Label className="small text-muted">{t('dragino_form_location')}</Form.Label>
            <Form.Control
              size="sm"
              type="number"
              value={locationId}
              onChange={(event) => {
                setLocationId(event.target.value);
                changed();
              }}
              data-testid="dragino-list-location"
            />
          </Form.Group>
          <Form.Group controlId="dragino-list-type" className="dragino-field">
            <Form.Label className="small text-muted">{t('dragino_col_type')}</Form.Label>
            <Form.Select
              size="sm"
              value={sensorType}
              onChange={(event) => {
                setSensorType(event.target.value as SensorType);
                changed();
              }}
              data-testid="dragino-list-type"
            >
              <option value="io_point">{t('dragino_type_io_point')}</option>
              <option value="dm_dragino">{t('dragino_type_dm_dragino')}</option>
            </Form.Select>
          </Form.Group>
          <Form.Group controlId="dragino-list-file" className="dragino-field dragino-form-hint">
            <Form.Label className="small text-muted">{t('dragino_list_file')}</Form.Label>
            <Form.Control
              size="sm"
              type="file"
              accept={LIST_FILE_TYPES}
              onChange={(event) => {
                setFile((event.target as HTMLInputElement).files?.[0] ?? null);
                changed();
              }}
              data-testid="dragino-list-file"
            />
          </Form.Group>
        </div>

        {error && (
          <Alert variant="danger" className="small mb-0" data-testid="dragino-list-error">
            {error}
          </Alert>
        )}
        {applied != null && (
          <Alert variant="success" className="small mb-0" data-testid="dragino-list-applied">
            {t('dragino_list_applied', { count: applied })}
          </Alert>
        )}
        {result && (
          <>
            <div className="small" data-testid="dragino-list-summary">
              <strong>
                {result.location.project_id ?? '–'} {result.location.name}
              </strong>
              {LIST_STATUSES.filter((status) => result.counts[status]).map((status) => (
                <span key={status} className="dragino-list-count">
                  <Badge bg={BADGE[status]}>{result.counts[status]}</Badge> {t(`dragino_list_status_${status}`)}
                </span>
              ))}
            </div>
            <SearchableDataTable
              columns={columns}
              data={result.rows}
              keyField="row"
              customStyles={progeoTableStyles}
              dense
              testId="dragino-list-table"
            />
            {(result.counts.conflict ?? 0) > 0 && (
              <p className="small text-muted mb-0">{t('dragino_list_conflict_hint')}</p>
            )}
            {swapPairs(result.rows).map((pair) => (
              <SwapPair
                key={`${pair[0].imei}-${pair[1].imei}`}
                pair={pair}
                locationId={result.location.id}
                replace={replace}
                onDone={() => void send(false)}
              />
            ))}
          </>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide} data-testid="dragino-list-close">
          {applied != null ? t('dragino_list_close') : t('dragino_cancel')}
        </Button>
        <Button
          variant="outline-primary"
          onClick={() => void send(false)}
          disabled={busy || !ready}
          data-testid="dragino-list-preview"
        >
          {busy && !result ? <Spinner size="sm" /> : t('dragino_list_preview')}
        </Button>
        <Button
          onClick={() => void send(true)}
          disabled={busy || !result || toApply === 0 || applied != null}
          data-testid="dragino-list-apply"
        >
          {busy && result ? <Spinner size="sm" /> : t('dragino_list_apply', { count: toApply })}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default DraginoSensorListModal;
