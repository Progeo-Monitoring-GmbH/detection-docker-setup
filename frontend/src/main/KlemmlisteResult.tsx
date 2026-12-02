import { Badge, Form, Spinner, Table } from 'react-bootstrap';
import { ListCheck } from 'react-bootstrap-icons';
import PillButton from '../components/ui/kit/PillButton';
import { repeatedTestId } from '../testIds';
import {
  type Device,
  deviceUpdateText,
  lineKey,
  lineMeasurePoint,
  type MappingPreview,
  mismatchText,
  pendingCount,
  type Preview,
  type PreviewLine,
  type UnitSummary,
  unitsNote,
} from './klemmlisteModel';
import type { KlemmlisteApplyState } from './useKlemmlisteApply';

const hasAny = (list: unknown[] | undefined) => (list?.length ?? 0) > 0;

/** "N sensor name(s) from" and the read lists - each can be taken out again. */
const ReadLists = ({ state }: { state: KlemmlisteApplyState }) => (
  <span className="lageplan-klemmliste-lists">
    <span>
      <strong>{state.sensorCount}</strong> sensor name(s) from
    </span>
    {state.jobs.map((job) => (
      <Badge
        key={job.id}
        bg="light"
        text="dark"
        className="lageplan-klemmliste-list"
        title={job.name}
        {...repeatedTestId('lageplan-wizard-klemmliste-list', job.name)}
      >
        {job.name}
        <button
          type="button"
          className="lageplan-klemmliste-list-remove"
          onClick={() => state.removeJob(job.id)}
          disabled={state.applying}
          aria-label={`Remove ${job.name}`}
          {...repeatedTestId('lageplan-wizard-klemmliste-list-remove', job.name)}
        >
          ×
        </button>
      </Badge>
    ))}
  </span>
);

/** The read lists (each can be taken out again), the device of a single list and the apply button. */
const ResultHead = ({ state, devices }: { state: KlemmlisteApplyState; devices: Device[] }) => {
  const { applying } = state;
  const pending = pendingCount(state.preview);
  return (
    <div className="lageplan-klemmliste-result-head">
      <ReadLists state={state} />
      {devices.length > 1 && !state.hasUnits && (
        <Form.Select
          size="sm"
          className="lageplan-klemmliste-device"
          value={state.deviceId}
          onChange={(event) => state.pickDevice(event.target.value === '' ? '' : Number(event.target.value))}
          aria-label="Device of the Klemmliste"
          data-testid="lageplan-wizard-klemmliste-device"
        >
          <option value="">
            {state.strategy === 'map' ? 'Pick the device of the list' : 'Positions are the sensor numbers of the location'}
          </option>
          {devices.map((device) => (
            <option key={device.id} value={device.id}>
              {device.label} (from sensor {device.first_sensor_order ?? 1})
            </option>
          ))}
        </Form.Select>
      )}
      <PillButton
        icon={applying ? <Spinner animation="border" size="sm" /> : <ListCheck size={13} />}
        label={`Apply ${pending} change(s)`}
        onClick={state.apply}
        disabled={applying || state.previewing || pending === 0}
        testId="lageplan-wizard-klemmliste-apply"
      />
    </div>
  );
};

/** The cad_factory's warnings of the lists (with several: named by list). */
const JobWarnings = ({ state }: { state: KlemmlisteApplyState }) => {
  const { jobs } = state;
  if (!jobs.some((job) => job.warnings.length > 0)) {
    return null;
  }
  return (
    <ul className="lageplan-klemmliste-warnings" data-testid="lageplan-wizard-klemmliste-warnings">
      {jobs.flatMap((job) =>
        job.warnings.map((warning) => (
          <li key={`${job.id}-${warning}`}>{jobs.length > 1 ? `${job.name}: ${warning}` : warning}</li>
        )),
      )}
    </ul>
  );
};

/** Renumber the points or map the inputs onto them - a warning when renumbering would change the past. */
const StrategyChoice = ({ state }: { state: KlemmlisteApplyState }) => {
  const { strategy } = state;
  const busy = state.previewing || state.applying;
  return (
    <div className="lageplan-klemmliste-strategy" data-testid="lageplan-wizard-klemmliste-strategy">
      <Form.Check
        type="radio"
        inline
        id="klemmliste-strategy-points"
        name="klemmliste-strategy"
        checked={strategy === 'points'}
        disabled={busy}
        onChange={() => state.pickStrategy('points')}
        label="Renumber the points to their inputs (changes the past too)"
        data-testid="lageplan-wizard-klemmliste-strategy-points"
      />
      <Form.Check
        type="radio"
        inline
        id="klemmliste-strategy-map"
        name="klemmliste-strategy"
        checked={strategy === 'map'}
        disabled={busy}
        onChange={() => state.pickStrategy('map')}
        label="Sensor mapping - the points keep their numbers (from now on)"
        data-testid="lageplan-wizard-klemmliste-strategy-map"
      />
      {state.preview?.suggested_strategy === 'map' && strategy === 'points' && (
        <div className="lageplan-klemmliste-note lageplan-klemmliste-note--warning">
          The location has measurements already: renumbering changes which point their values belong to.
        </div>
      )}
    </div>
  );
};

/** Strategy "map": what a device's mapping changes. */
const MappingSummary = ({ mapping }: { mapping: MappingPreview }) => (
  <div className="lageplan-klemmliste-mapping" {...repeatedTestId('lageplan-wizard-klemmliste-mapping', mapping.device_id)}>
    <div>
      {mapping.unit ? `${mapping.unit} → ` : ''}
      <strong>{mapping.device_label}</strong>: <strong>{mapping.positions.length}</strong> input(s)
      mapped, <strong>{mapping.remapped}</strong> differ from the formula
      {mapping.changed > 0 ? `, ${mapping.changed} change from now on` : ', nothing changes'}.
    </div>
    {mapping.unmapped_inputs.length > 0 && (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-klemmliste-unmapped">
        Inputs without sensor (left out, never alarm): {mapping.unmapped_inputs.join(', ')}
      </div>
    )}
    {mapping.manual_replaced.length > 0 && (
      <div
        className="lageplan-klemmliste-note lageplan-klemmliste-note--warning"
        data-testid="lageplan-wizard-klemmliste-manual-replaced"
      >
        Set by hand in step 8, replaced by the list:{' '}
        {mapping.manual_replaced
          .map(
            (replaced) =>
              `input ${replaced.position} sensor ${replaced.manual ?? 'none'} → ` + `${replaced.klemmliste ?? 'none'}`,
          )
          .join('; ')}
      </div>
    )}
  </div>
);

/** The device's sensor count against the unit's rows. */
const UnitCount = ({ unit }: { unit: UnitSummary }) => {
  if (unit.sensor_count == null) {
    return <span className="lageplan-klemmliste-muted">unknown</span>;
  }
  return unit.count_matches ? (
    <span>{unit.sensor_count} ✓</span>
  ) : (
    <strong>
      {unit.sensor_count} ≠ {unit.rows}
    </strong>
  );
};

/** A measuring unit: its device (changeable), its rows and the sensor numbers it gets. */
const UnitRow = ({
  unit,
  devices,
  onPick,
}: {
  unit: UnitSummary;
  devices: Device[];
  onPick: (unit: string, device: number | null) => void;
}) => (
  <tr
    className={
      unit.device_id == null || unit.count_matches === false
        ? 'lageplan-klemmliste-unit lageplan-klemmliste-unit--warning'
        : 'lageplan-klemmliste-unit'
    }
    {...repeatedTestId('lageplan-wizard-klemmliste-unit', unit.unit)}
  >
    <td>{unit.unit}</td>
    <td>
      <Form.Select
        size="sm"
        value={unit.device_id ?? ''}
        onChange={(event) => onPick(unit.unit, event.target.value === '' ? null : Number(event.target.value))}
        aria-label={`Device of ${unit.unit}`}
        {...repeatedTestId('lageplan-wizard-klemmliste-unit-device', unit.unit)}
      >
        <option value="">– none (left out) –</option>
        {devices.map((device) => (
          // The id too: the controllers of a location are often all "smartex dm".
          <option key={device.id} value={device.id}>
            {device.label} #{device.id} (now from sensor {device.first_sensor_order ?? 1})
          </option>
        ))}
      </Form.Select>
    </td>
    <td>{unit.rows}</td>
    <td>
      <UnitCount unit={unit} />
    </td>
    <td>
      {unit.device_id == null ? '–' : `${unit.first_sensor_order}–${unit.last_sensor_order ?? unit.first_sensor_order}`}
    </td>
  </tr>
);

/** The list's sensors against the location's measure points. */
const TotalNote = ({ preview }: { preview: Preview }) => {
  if (preview.rows_total == null || !preview.point_orders) {
    return null;
  }
  const same = preview.rows_total === preview.point_orders.count;
  return (
    <div
      className={same ? 'lageplan-klemmliste-note' : 'lageplan-klemmliste-note lageplan-klemmliste-note--warning'}
      data-testid="lageplan-wizard-klemmliste-total"
    >
      {preview.rows_total} sensor(s) in the list, {preview.point_orders.count} measure point(s) at the
      location {same ? '✓' : '- they differ'}
    </div>
  );
};

/** Several measuring units: their devices, the sensor count checks and what applying changes on the devices. */
const UnitsSection = ({
  preview,
  devices,
  onPick,
}: {
  preview: Preview;
  devices: Device[];
  onPick: (unit: string, device: number | null) => void;
}) => (
  <div className="lageplan-klemmliste-units" data-testid="lageplan-wizard-klemmliste-units">
    <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-klemmliste-units-note">
      {unitsNote(preview)}
    </div>
    <Table size="sm" className="mb-0">
      <thead>
        <tr>
          <th>Measuring unit</th>
          <th>Device</th>
          <th>Sensors in the list</th>
          <th>Device measures</th>
          <th>Sensor numbers</th>
        </tr>
      </thead>
      <tbody>
        {preview.units?.map((unit) => (
          <UnitRow key={unit.unit} unit={unit} devices={devices} onPick={onPick} />
        ))}
      </tbody>
    </Table>
    <TotalNote preview={preview} />
    {hasAny(preview.device_updates) && (
      <ul className="lageplan-klemmliste-device-updates" data-testid="lageplan-wizard-klemmliste-device-updates">
        {preview.device_updates?.map((update) => (
          <li key={update.device_id} {...repeatedTestId('lageplan-wizard-klemmliste-device-update', update.device_id)}>
            {update.unit} → {update.device_label}: {deviceUpdateText(update)}
          </li>
        ))}
      </ul>
    )}
    {hasAny(preview.device_assignments) && (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-klemmliste-device-assignments">
        <strong>{preview.device_assignments?.length}</strong> sensor(s) named right already go onto their
        device.
      </div>
    )}
    {hasAny(preview.unit_warnings) && (
      <ul className="lageplan-klemmliste-warnings" data-testid="lageplan-wizard-klemmliste-unit-warnings">
        {preview.unit_warnings?.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    )}
  </div>
);

/** How the list numbers the points: mapping resets, an MPLE list, renumbering by plan label. */
const NumberingNotes = ({ preview }: { preview: Preview }) => (
  <>
    {preview.strategy !== 'map' && hasAny(preview.mapping_resets) && (
      <div
        className="lageplan-klemmliste-note lageplan-klemmliste-note--warning"
        data-testid="lageplan-wizard-klemmliste-mapping-resets"
      >
        Renumbering counts every input from the device&apos;s first sensor on - applying replaces the inputs
        set in step 8 of{' '}
        <b>{preview.mapping_resets?.map((reset) => reset.device_label).join(', ')}</b>.
      </div>
    )}
    {preview.mple_names && (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-klemmliste-mple">
        An MPLE list: its sensors are named MPLE-POS (e.g. 149-7), and so are the measure points the
        Auto-Repair placed on the MPLE lines (step 5) - each sensor is the point of its name, on whatever plan.
        A sensor without such a point gets none: run the Auto-Repair of its plan first.{' '}
        {preview.strategy === 'map' ? 'Its input is mapped onto that point.' : 'That point moves to its input.'}
      </div>
    )}
    {preview.mode === 'renumber' && !preview.mple_names && hasAny(preview.moves) && (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-klemmliste-renumber">
        The measure points are numbered by their plan label (e.g. D_124 is point 124). Applying moves
        each one to its input - sensor number (MUX - 1) × 16 + PIN - and names it, so the plan shows the
        readings of the right input. Points not in the list keep their number.
      </div>
    )}
  </>
);

/** The points the list can't name: conflicts, missing and unnamed points. */
const PointNotes = ({ preview }: { preview: Preview }) => (
  <>
    {hasAny(preview.conflicts) && (
      <div
        className="lageplan-klemmliste-note lageplan-klemmliste-note--warning"
        data-testid="lageplan-wizard-klemmliste-conflicts"
      >
        {preview.conflicts?.length} sensor(s) can&apos;t move: their input&apos;s number is taken by a point the
        list doesn&apos;t move away. They stay as they are.
      </div>
    )}
    {preview.missing.length > 0 && preview.point_orders && preview.mode !== 'renumber' && (
      <div
        className="lageplan-klemmliste-note lageplan-klemmliste-note--warning"
        data-testid="lageplan-wizard-klemmliste-mismatch"
      >
        {mismatchText({ ...preview, point_orders: preview.point_orders })}
      </div>
    )}
    {preview.without_name.length > 0 && (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-klemmliste-unnamed">
        Measure points the Klemmliste does not name: {preview.without_name.join(', ')}
      </div>
    )}
  </>
);

/** What happens to the line's measure point. */
const LineChange = ({ line }: { line: PreviewLine }) => {
  switch (line.state) {
    case 'move':
      return (
        <span>
          {line.old || '(no name)'} → {line.new}, number {line.from_order} → {line.sensor_order}
        </span>
      );
    case 'conflict':
      return <span className="lageplan-klemmliste-muted">number {line.sensor_order} is taken</span>;
    case 'change':
      return (
        <span>
          {line.old || '(no name)'} → {line.new}
        </span>
      );
    case 'same':
      return <span className="lageplan-klemmliste-muted">unchanged</span>;
    default:
      return <span className="lageplan-klemmliste-muted">no measure point</span>;
  }
};

/** One position of the list and what happens to its measure point. */
const LineRow = ({ line, hasUnits }: { line: PreviewLine; hasUnits: boolean }) => (
  <tr
    className={`lageplan-klemmliste-line lageplan-klemmliste-line--${line.state}`}
    {...repeatedTestId('lageplan-wizard-klemmliste-line', lineKey(line))}
  >
    {hasUnits && <td>{line.unit ?? '–'}</td>}
    <td>{line.position}</td>
    <td>{line.mux != null ? `${line.mux} / ${line.pin}` : '–'}</td>
    <td>{line.new}</td>
    <td>{lineMeasurePoint(line)}</td>
    <td>
      <LineChange line={line} />
    </td>
  </tr>
);

/** The preview's lines - a spinner while the first preview loads. */
const PreviewTable = ({ state }: { state: KlemmlisteApplyState }) => {
  if (state.previewing && !state.preview) {
    return (
      <div className="lageplan-klemmliste-note">
        <Spinner animation="border" size="sm" className="me-2" />
        Comparing with the measure points…
      </div>
    );
  }
  return (
    <div className="lageplan-klemmliste-table">
      <Table size="sm" className="mb-0">
        <thead>
          <tr>
            {state.hasUnits && <th>Unit</th>}
            <th>Position</th>
            <th>MUX / PIN</th>
            <th>Sensor</th>
            <th>Measure point</th>
            <th>Now</th>
          </tr>
        </thead>
        <tbody>
          {state.lines.map((line) => (
            <LineRow key={lineKey(line)} line={line} hasUnits={state.hasUnits} />
          ))}
        </tbody>
      </Table>
    </div>
  );
};

/** The read Klemmlisten: their preview against the measure points and applying them. */
const KlemmlisteResult = ({ state, devices }: { state: KlemmlisteApplyState; devices: Device[] }) => {
  const { preview } = state;
  return (
    <div className="lageplan-klemmliste-result" data-testid="lageplan-wizard-klemmliste-result">
      <ResultHead state={state} devices={devices} />
      <JobWarnings state={state} />
      <StrategyChoice state={state} />
      {preview?.strategy === 'map' &&
        (preview.mappings ?? []).map((mapping) => <MappingSummary key={mapping.device_id} mapping={mapping} />)}
      {preview && hasAny(preview.units) && (
        <UnitsSection preview={preview} devices={devices} onPick={state.pickUnitDevice} />
      )}
      {preview && <NumberingNotes preview={preview} />}
      {preview && <PointNotes preview={preview} />}
      <PreviewTable state={state} />
    </div>
  );
};

export default KlemmlisteResult;
