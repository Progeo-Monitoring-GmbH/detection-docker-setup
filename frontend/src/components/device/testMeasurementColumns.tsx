import { Badge, Button } from 'react-bootstrap';
import { Clipboard } from 'react-bootstrap-icons';
import type { TableColumn } from 'react-data-table-component';
import { formatDate } from '../../main/dateFormat';
import { qualityBg, type TestCheck, type TestMeasurement } from './testMeasurements';
import { repeatedTestId } from '../../testIds';

const STATUS: Record<TestCheck['status'], { bg: string; label: string }> = {
  ok: { bg: 'success', label: 'OK' },
  warn: { bg: 'warning', label: 'Check' },
  fail: { bg: 'danger', label: 'Failed' },
};

export const formatTime = (value: string | null) => formatDate(value, 'dateTimeSeconds');

/** The check of a measurement: status, rising sensors (and where), reasons and MUX faults. */
const CheckCell = ({ row, expected }: { row: TestMeasurement; expected: number }) => (
  <div className="small py-2">
    <Badge bg={STATUS[row.check.status].bg} {...repeatedTestId('provision-test-check', row.id)}>
      {STATUS[row.check.status].label}
    </Badge>
    <div className="mt-1">
      {row.check.rising}/{expected} rising
      {row.check.start != null && row.check.rising > 0 && (
        <span className="text-muted">
          {' '}
          (S{row.check.start}–S{row.check.end})
        </span>
      )}
    </div>
    {row.check.reasons.map((reason) => (
      <div key={reason} className="text-muted">
        {reason}
      </div>
    ))}
    {(row.mux_faults ?? []).map((fault) => (
      <div key={fault.mux} className="text-danger fw-semibold">
        MUX {fault.mux}: {fault.missing_channels} channel(s) missing
      </div>
    ))}
  </div>
);

const QualityBadge = ({ quality }: { quality: number }) => {
  const bg = qualityBg(quality);
  return (
    <Badge bg={bg} text={bg === 'warning' ? 'dark' : undefined}>
      {quality}%
    </Badge>
  );
};

/** The columns of the test measurements; `expected`: rising sensors a passing test has. */
export const testMeasurementColumns = (
  expected: number,
  onCopy: (row: TestMeasurement) => void,
): TableColumn<TestMeasurement>[] => [
  {
    id: 'time',
    name: 'Time',
    selector: (row) => row.time ?? '',
    sortable: true,
    cell: (row) => (
      <div className="small" {...repeatedTestId('provision-test-measurement', row.id)}>
        {formatTime(row.time)}
        {row.event && <div className="text-muted">{row.event}</div>}
      </div>
    ),
    width: '150px',
  },
  {
    id: 'check',
    name: 'Check',
    selector: (row) => row.check.status,
    sortable: true,
    cell: (row) => <CheckCell row={row} expected={expected} />,
    width: '220px',
    wrap: true,
  },
  {
    id: 'mux',
    name: 'MUX',
    selector: (row) => row.check.mux ?? 0,
    sortable: true,
    cell: (row) =>
      row.check.mux ? (
        <Badge bg="primary">MUX {row.check.mux}</Badge>
      ) : (
        <span className="text-muted">–</span>
      ),
    width: '86px',
  },
  {
    id: 'quality',
    name: 'Quality',
    selector: (row) => row.check.quality,
    sortable: true,
    cell: (row) => <QualityBadge quality={row.check.quality} />,
    width: '90px',
  },
  {
    id: 'noise',
    name: 'Noise',
    selector: (row) => row.check.noise,
    sortable: true,
    cell: (row) => (
      <div
        className="small"
        title={`Sum of values outside the test segment: ${row.check.noise}`}
      >
        {row.check.noise_sensors} sensors
        <div className="text-muted">Σ {row.check.noise}</div>
      </div>
    ),
    width: '110px',
  },
  {
    id: 'sensors',
    name: 'Sensors',
    selector: (row) => row.count,
    sortable: true,
    cell: (row) => (
      <div className="small">
        {row.count}
        <div className="text-muted">max {row.max ?? '-'}</div>
      </div>
    ),
    width: '90px',
  },
  {
    id: 'pairs',
    name: 'Pairs',
    selector: (row) => row.pairs.length,
    sortable: true,
    cell: (row) => (
      <img
        src={row.png}
        alt={`Pairs: ${row.pairs.join(', ')}`}
        title={row.pairs.join(', ')}
        className="provision-test-pairs my-2"
      />
    ),
    minWidth: '200px',
    grow: 3,
  },
  {
    id: 'copy',
    name: '',
    button: true,
    sortable: false,
    cell: (row) => (
      <Button
        size="sm"
        variant="outline-secondary"
        className="py-0"
        title="Copy measurement data to the clipboard"
        aria-label="Copy measurement data to the clipboard"
        onClick={() => onCopy(row)}
        {...repeatedTestId('provision-test-copy', row.id)}
      >
        <Clipboard size={14} />
      </Button>
    ),
    width: '54px',
  },
];
