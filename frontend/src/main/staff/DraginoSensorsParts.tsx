import type { TFunction } from 'i18next';
import { useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import type { SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import { formatDate } from '../dateFormat';
import {
  batteryText,
  canRegister,
  signalText,
  type AssignForm,
  type DraginoSensor,
  type SensorType,
  type UnassignedSensor,
} from './draginoSensors';

const lastSeen = (value: string | null | undefined) => (value ? formatDate(value) : '–');

type Labelled = { label: string | null; imei: string; iccid: string | null };
type Health = { last_seen?: string | null; battery_v?: number | null; signal?: number | null };

/** The sensor column: label over IMEI (sensor table and list import). */
export const sensorColumn = <T extends Labelled>(t: TFunction): SearchableColumn<T> => ({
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
});

/** Last seen, battery and signal - `boldBattery`: the battery value in bold. */
const healthColumns = <T extends Health>(t: TFunction, boldBattery: boolean): SearchableColumn<T>[] => [
  {
    name: t('dragino_col_last_seen'),
    selector: (row) => row.last_seen ?? '',
    sortable: true,
    cell: (row) => <strong className="small">{lastSeen(row.last_seen)}</strong>,
  },
  {
    name: t('dragino_col_battery'),
    selector: (row) => row.battery_v ?? 0,
    sortable: true,
    cell: (row) =>
      boldBattery ? (
        <strong className="small">{batteryText(row.battery_v)}</strong>
      ) : (
        <span className="small">{batteryText(row.battery_v)}</span>
      ),
  },
  {
    name: t('dragino_col_signal'),
    selector: (row) => row.signal ?? -1,
    sortable: true,
    cell: (row) => <span className="small">{signalText(row.signal)}</span>,
  },
];

export const sensorColumns = (t: TFunction): SearchableColumn<DraginoSensor>[] => [
  sensorColumn(t),
  {
    name: t('dragino_col_location'),
    selector: (row) => row.project_id ?? 0,
    sortable: true,
    grow: 2,
    cell: (row) => (
      <div className="small">
        <div className="fw-bold">{row.project_id ?? '–'}</div>
        <span className="text-muted">{row.location_name ?? `#${row.location_id}`}</span>
      </div>
    ),
    searchText: (row) => `${row.project_id ?? ''} ${row.location_name ?? ''}`,
  },
  {
    name: t('dragino_col_type'),
    selector: (row) => row.sensor_type,
    sortable: true,
    cell: (row) => <span className="small">{t(`dragino_type_${row.sensor_type}`)}</span>,
  },
  {
    name: t('dragino_col_state'),
    // Warnings first, then active, then replaced.
    selector: (row) => (row.warnings?.length ? 2 : row.active ? 1 : 0),
    sortable: true,
    grow: 2,
    cell: (row) => (
      <div className="small dragino-state">
        <span className={row.active ? '' : 'text-muted'} title={row.device !== row.imei ? row.device : undefined}>
          {row.active ? t('dragino_active') : t('dragino_replaced', { date: formatDate(row.valid_until, 'date') })}
        </span>
        {row.warnings?.map((warning) => (
          <Badge key={warning} bg="warning" text="dark" {...repeatedTestId(`dragino-warning-${warning}`, row.imei)}>
            {t(`dragino_warning_${warning}`)}
          </Badge>
        ))}
      </div>
    ),
    searchText: (row) => (row.warnings ?? []).map((warning) => t(`dragino_warning_${warning}`)).join(' '),
  },
  ...healthColumns<DraginoSensor>(t, true),
  {
    name: t('dragino_col_firmware'),
    selector: (row) => row.firmware ?? '',
    sortable: true,
    cell: (row) => <span className="small">{row.firmware ?? '–'}</span>,
  },
];

export const unassignedColumns = (
  t: TFunction,
  onAssign: (imei: string) => void,
): SearchableColumn<UnassignedSensor>[] => [
  {
    name: 'IMEI',
    selector: (row) => row.imei,
    sortable: true,
    grow: 2,
    cell: (row) => <strong className="small">{row.imei}</strong>,
    searchText: (row) => row.imei,
  },
  {
    name: t('dragino_col_packets'),
    selector: (row) => row.packets,
    sortable: true,
    right: true,
    cell: (row) => <strong className="small">{row.packets}</strong>,
  },
  ...healthColumns<UnassignedSensor>(t, false),
  {
    name: '',
    button: true,
    width: '130px',
    cell: (row) => (
      <Button size="sm" variant="outline-primary" onClick={() => onAssign(row.imei)} {...repeatedTestId('dragino-assign', row.imei)}>
        {t('dragino_assign')}
      </Button>
    ),
  },
];

type AssignModalProps = {
  form: AssignForm | null;
  onChange: (form: AssignForm) => void;
  onHide: () => void;
  onSave: (form: AssignForm) => Promise<string | null>;
  /** A registered sensor: its swap for a new one can be entered too. */
  onReplace?: (oldImei: string, newImei: string, since: string) => Promise<string | null>;
  /** The default wetness threshold (mA), shown while the field is empty. */
  defaultWet?: number;
};

/** The swap of a registered sensor: new IMEI from a date on (the history stays). */
const ReplaceSection = ({
  imei,
  onReplace,
  onDone,
}: {
  imei: string;
  onReplace: NonNullable<AssignModalProps['onReplace']>;
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  const [newImei, setNewImei] = useState('');
  const [since, setSince] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = /^\d{15}$/.test(newImei.trim()) && newImei.trim() !== imei && since !== '';
  const save = async () => {
    setSaving(true);
    setError(null);
    const reason = await onReplace(imei, newImei, since);
    setSaving(false);
    if (reason) {
      setError(reason);
    } else {
      onDone();
    }
  };
  return (
    <div className="dragino-form dragino-form-hint dragino-replace" data-testid="dragino-replace">
      <div className="dragino-form-hint small fw-bold">{t('dragino_replace_title')}</div>
      <Form.Group controlId="dragino-replace-imei" className="dragino-field">
        <Form.Label className="small text-muted">{t('dragino_replace_new_imei')}</Form.Label>
        <Form.Control size="sm" value={newImei} onChange={(event) => setNewImei(event.target.value)} data-testid="dragino-replace-imei" />
      </Form.Group>
      <Form.Group controlId="dragino-replace-since" className="dragino-field">
        <Form.Label className="small text-muted">{t('dragino_replace_since')}</Form.Label>
        <Form.Control size="sm" type="date" value={since} onChange={(event) => setSince(event.target.value)} data-testid="dragino-replace-since" />
      </Form.Group>
      <p className="small text-muted dragino-form-hint">{t('dragino_replace_hint')}</p>
      {error && (
        <Alert variant="danger" className="small mb-0 dragino-form-hint" data-testid="dragino-replace-error">
          {error}
        </Alert>
      )}
      <div className="dragino-form-hint">
        <Button size="sm" variant="outline-warning" onClick={() => void save()} disabled={saving || !ready} data-testid="dragino-replace-save">
          {saving ? <Spinner size="sm" /> : t('dragino_replace_save')}
        </Button>
      </div>
    </div>
  );
};

/** Register a sensor or assign an unknown IMEI to a location. */
export const AssignModal = ({ form, onChange, onHide, onSave, onReplace, defaultWet }: AssignModalProps) => {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!form) {
    return null;
  }
  const set = (field: keyof AssignForm) => (event: { target: { value: string } }) =>
    onChange({ ...form, [field]: event.target.value });
  const save = async () => {
    setSaving(true);
    setError(null);
    const reason = await onSave(form);
    setSaving(false);
    if (reason) {
      setError(reason);
    } else {
      onHide();
    }
  };
  const field = (name: keyof AssignForm, label: string, extra: { type?: string; placeholder?: string } = {}) => (
    <Form.Group controlId={`dragino-${name}`} className="dragino-field">
      <Form.Label className="small text-muted">{label}</Form.Label>
      <Form.Control size="sm" value={form[name]} onChange={set(name)} data-testid={`dragino-form-${name}`} {...extra} />
    </Form.Group>
  );

  return (
    <Modal show onHide={onHide} dialogClassName="dragino-modal" data-testid="dragino-assign-modal">
      <Modal.Header closeButton>
        <Modal.Title as="h5">
          {t('dragino_assign_title')} <strong>{form.imei || '…'}</strong>
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="dragino-form">
        {field('imei', 'IMEI')}
        {field('location_id', t('dragino_form_location'), { type: 'number' })}
        {field('label', t('dragino_form_label'), { placeholder: 'smartex io 1' })}
        <Form.Group controlId="dragino-sensor_type" className="dragino-field">
          <Form.Label className="small text-muted">{t('dragino_col_type')}</Form.Label>
          <Form.Select
            size="sm"
            value={form.sensor_type}
            onChange={(event) => onChange({ ...form, sensor_type: event.target.value as SensorType })}
            data-testid="dragino-form-sensor_type"
          >
            <option value="io_point">{t('dragino_type_io_point')}</option>
            <option value="dm_dragino">{t('dragino_type_dm_dragino')}</option>
          </Form.Select>
        </Form.Group>
        {form.sensor_type === 'io_point' && field('divider_ohm', t('dragino_form_divider'), { type: 'number' })}
        {form.sensor_type === 'io_point' && field('divider_real_ohm', t('dragino_form_divider_real'), { type: 'number' })}
        {form.sensor_type === 'io_point' &&
          field('wet_threshold_ma', t('dragino_form_wet'), {
            type: 'number',
            placeholder: defaultWet != null ? t('dragino_form_wet_default', { value: defaultWet }) : undefined,
          })}
        {field('measure_point', t('dragino_form_point'), { type: 'number' })}
        {field('firmware', t('dragino_col_firmware'), { placeholder: 'v1.2.5' })}
        {field('iccid', 'ICCID')}
        <p className="small text-muted dragino-form-hint">{t('dragino_assign_hint')}</p>
        {error && (
          <Alert variant="danger" className="small mb-0 dragino-form-hint" data-testid="dragino-assign-error">
            {error}
          </Alert>
        )}
        {onReplace && <ReplaceSection imei={form.imei} onReplace={onReplace} onDone={onHide} />}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide}>
          {t('dragino_cancel')}
        </Button>
        <Button onClick={() => void save()} disabled={saving || !canRegister(form)} data-testid="dragino-assign-save">
          {saving ? <Spinner size="sm" /> : t('dragino_save')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};
