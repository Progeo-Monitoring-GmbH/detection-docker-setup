import { createContext, useContext, useMemo } from 'react';
import { Badge, Form, Spinner } from 'react-bootstrap';
import { ArrowCounterclockwise, Diagram3, Save } from 'react-bootstrap-icons';
import type { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import PillButton from '../components/ui/kit/PillButton';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { formatDate } from './dateFormat';
import {
  type MappingDraft,
  type MappingInput,
  type MappingVersion,
  ORIGIN_LABEL,
  type SensorMappingAnswer,
  SOURCE_BADGE,
  SOURCE_LABEL,
} from './sensorMapping';
import { type SensorMapping, useSensorMapping } from './useSensorMapping';
import './SensorMappingPanel.css';

type Auth = ReturnType<typeof useAuth>;

type Draft = { draft: MappingDraft; setNumber: (position: number, value: string) => void };

/** The typed numbers - read by the cells, so the columns stay the same while typing (focus kept). */
const DraftContext = createContext<Draft>({ draft: {}, setNumber: () => undefined });

const SensorCell = ({ row }: { row: MappingInput }) => {
  const { draft, setNumber } = useContext(DraftContext);
  return (
    <Form.Control
      size="sm"
      className="sensor-mapping-input"
      inputMode="numeric"
      value={row.position in draft ? draft[row.position] : (row.sensor_order ?? '').toString()}
      placeholder="none"
      onChange={(event) => setNumber(row.position, event.target.value.replace(/\D/g, ''))}
      aria-label={`Sensor of input ${row.position}`}
      data-testid="sensor-mapping-input"
      data-test-key={row.position}
    />
  );
};

/** The table's columns: input, sensor (staff: editable) and where the number comes from. */
const mappingColumns = (staff: boolean): SearchableColumn<MappingInput>[] => [
  {
    id: 'position',
    name: 'Input',
    selector: (row) => row.position,
    sortable: true,
    width: '90px',
    cell: (row) => <strong>{row.position}</strong>,
  },
  {
    id: 'sensor',
    name: 'Sensor',
    selector: (row) => row.sensor_order ?? 0,
    sortable: true,
    searchText: (row) => (row.sensor_order == null ? 'none' : String(row.sensor_order)),
    cell: (row) => (staff ? <SensorCell row={row} /> : <strong>{row.sensor_order ?? '–'}</strong>),
  },
  {
    id: 'source',
    name: 'From',
    selector: (row) => row.source,
    sortable: true,
    searchText: (row) => SOURCE_LABEL[row.source],
    cell: (row) => (
      <Badge
        bg={SOURCE_BADGE[row.source]}
        text="dark"
        data-testid="sensor-mapping-source"
        data-test-key={row.position}
      >
        {SOURCE_LABEL[row.source]}
      </Badge>
    ),
  },
];

/** The device choice (more than one device) and, for staff, save and "back to the formula". */
const MappingActions = ({
  mapping,
  devices,
  staff,
}: {
  mapping: SensorMapping;
  devices: { id: number; label: string }[];
  staff: boolean;
}) => {
  const { deviceId, setDeviceId, answer, saving, changeCount, save, reset } = mapping;
  const mapped = (answer?.inputs ?? []).some((input) => input.source !== 'formula');
  return (
    <span className="lageplan-klemmliste-actions">
      {devices.length > 1 && (
        <Form.Select
          size="sm"
          className="sensor-mapping-device"
          value={deviceId ?? ''}
          onChange={(event) => setDeviceId(Number(event.target.value))}
          aria-label="Device of the sensor mapping"
          data-testid="sensor-mapping-device"
        >
          {devices.map((device) => (
            <option key={device.id} value={device.id}>
              {device.label}
            </option>
          ))}
        </Form.Select>
      )}
      {staff && (
        <>
          <PillButton
            icon={saving ? <Spinner animation="border" size="sm" /> : <Save size={13} />}
            label={`Save ${changeCount} change(s)`}
            onClick={save}
            disabled={saving || changeCount === 0}
            testId="sensor-mapping-save"
          />
          {mapped && (
            <PillButton
              variant="ghost"
              icon={<ArrowCounterclockwise size={13} />}
              label="Back to the formula"
              onClick={reset}
              disabled={saving}
              testId="sensor-mapping-reset"
            />
          )}
        </>
      )}
    </span>
  );
};

/** The inputs' table - while loading a note, without inputs the hint to read the Klemmliste. */
const MappingTable = ({
  answer,
  loading,
  columns,
  draft,
}: {
  answer: SensorMappingAnswer | null;
  loading: boolean;
  columns: SearchableColumn<MappingInput>[];
  draft: Draft;
}) => {
  if (loading && !answer) {
    return (
      <div className="lageplan-klemmliste-note">
        <Spinner animation="border" size="sm" className="me-2" />
        Loading the mapping…
      </div>
    );
  }
  if (!answer) {
    return null;
  }
  if (answer.inputs.length === 0) {
    return (
      <div className="lageplan-klemmliste-note" data-testid="sensor-mapping-empty">
        The device has no sensor count yet - read its Klemmliste first.
      </div>
    );
  }
  return (
    <DraftContext.Provider value={draft}>
      <SearchableDataTable<MappingInput, number>
        columns={columns}
        data={answer.inputs}
        dense
        keyField="position"
        testId="sensor-mapping-table"
        mobileColumns={['position', 'sensor']}
        pagination={answer.inputs.length > 50}
        paginationPerPage={50}
      />
    </DraftContext.Provider>
  );
};

/** The newest mapping versions: from when, where from, how many inputs. */
const MappingVersions = ({ versions }: { versions: MappingVersion[] }) => (
  <ul className="sensor-mapping-versions" data-testid="sensor-mapping-versions">
    {versions.slice(0, 5).map((version) => (
      <li key={version.id}>
        From <strong>{formatDate(version.valid_from)}</strong>: {ORIGIN_LABEL[version.origin]}
        {version.source_name ? ` (${version.source_name})` : ''}
        {version.mapped ? `, ${version.inputs} input(s)` : ''}
      </li>
    ))}
  </ul>
);

/**
 * Which sensor each input of a device measures (backend helper/sensor_mapping.py):
 * by default first sensor + input - 1, else the mapping the Klemmliste wrote
 * or staff set by hand. Staff correct single inputs here - a new version from
 * now on, measurements before keep their meaning. An empty number: no sensor
 * on that input (its values are left out, it never alarms).
 */
const SensorMappingPanel = ({
  auth,
  locationId,
  devices,
  staff,
  revision = 0,
}: {
  auth: Auth;
  /** The location's project id (measure_points' location_id). */
  locationId: number;
  devices: { id: number; label: string }[];
  staff: boolean;
  /** Bumped when the Klemmliste wrote a mapping: read again. */
  revision?: number;
}) => {
  const mapping = useSensorMapping(auth, locationId, devices, revision);
  const { answer, loading, draft, setNumber } = mapping;
  const columns = useMemo(() => mappingColumns(staff), [staff]);
  const draftValue = useMemo<Draft>(() => ({ draft, setNumber }), [draft, setNumber]);

  if (devices.length === 0) {
    return null;
  }

  return (
    <div className="lageplan-klemmliste-section sensor-mapping" data-testid="sensor-mapping-panel">
      <div className="lageplan-klemmliste-section-head">
        <span className="lageplan-klemmliste-section-title">
          <Diagram3 size={14} className="me-1" />
          Sensor mapping
        </span>
        <MappingActions mapping={mapping} devices={devices} staff={staff} />
      </div>
      <div className="lageplan-klemmliste-note">
        Which sensor each input of the device measures. By default input <strong>n</strong> is sensor{' '}
        <strong>{answer?.first_sensor_order ?? 1} + n - 1</strong>; the Klemmliste (strategy &quot;sensor mapping&quot;)
        or a correction here overrides it. Changes count <strong>from now on</strong> - earlier measurements keep their
        meaning. An empty number: no sensor on that input.
      </div>
      <MappingTable answer={answer} loading={loading} columns={columns} draft={draftValue} />
      {answer && answer.versions.length > 0 && <MappingVersions versions={answer.versions} />}
    </div>
  );
};

export default SensorMappingPanel;
