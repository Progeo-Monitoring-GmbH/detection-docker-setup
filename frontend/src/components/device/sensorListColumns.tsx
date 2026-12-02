import type { TFunction } from 'i18next';
import type { TableColumn } from 'react-data-table-component';
import { repeatedTestId } from '../../testIds';
import { byNumberNullsLast } from '../ui/kit/sortNullsLast';
import { formatReading, formatThreshold, mvToOhm, readingRatio, type ReadingUnit } from './readingUnit';
import type { SensorListRow } from './SensorListTable';

type Column = TableColumn<SensorListRow>;

/** The number a reading sorts by in the shown unit (a ratio needs the row's threshold). */
const sortKey = (row: SensorListRow, value: number | null, unit: ReadingUnit) =>
  unit === 'ratio' ? readingRatio(value, row.threshold) : unit === 'ohm' ? mvToOhm(value, row.pulldown) : value;

/** Above the threshold - never for a disabled sensor. */
const isOver = (row: SensorListRow, value: number | null) =>
  !row.disabled && value != null && row.threshold != null && value > row.threshold;

/** The class of a reading: gray when disabled, red when over. */
const readingClass = (row: SensorListRow, value: number | null, base = '') =>
  [base, row.disabled ? 'sensor-list--disabled' : isOver(row, value) ? 'sensor-list--over' : '']
    .filter(Boolean)
    .join(' ') || undefined;

const byNumber = byNumberNullsLast<SensorListRow>;

/** A reading as the shown unit formats it. */
const shown = (row: SensorListRow, value: number | null, unit: ReadingUnit) =>
  formatReading(value, { unit, threshold: row.threshold, pulldown: row.pulldown });

/** Selector and sort of a reading column, by its number in the shown unit. */
const readingSort = (pick: (row: SensorListRow) => number | null, unit: ReadingUnit) => ({
  selector: (row: SensorListRow) => sortKey(row, pick(row), unit) ?? -Infinity,
  sortable: true,
  sortFunction: byNumber((row) => sortKey(row, pick(row), unit)),
});

const sensorColumn = (t: TFunction, testId: string): Column => ({
  id: 'sensor',
  name: t('status_sensor_table_sensor'),
  selector: (row) => row.label,
  sortable: true,
  // Sensor numbers in their natural order ("2" before "10").
  sortFunction: (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }),
  cell: (row) => (
    <span
      className={readingClass(row, null, 'sensor-list-strong')}
      title={row.disabled ? t('status_sensor_table_disabled_hint') : undefined}
      {...repeatedTestId(`${testId}-row`, row.key)}
    >
      {row.label}
    </span>
  ),
  grow: 1.4,
});

const valueColumn = (t: TFunction, testId: string, unit: ReadingUnit): Column => ({
  id: 'value',
  name: t('status_sensor_table_value'),
  ...readingSort((row) => row.value, unit),
  cell: (row) => (
    <span
      className={readingClass(row, row.value, 'sensor-list-strong')}
      {...repeatedTestId(`${testId}-value`, row.key)}
    >
      {shown(row, row.value, unit)}
    </span>
  ),
  right: true,
});

const maxColumn = (t: TFunction, unit: ReadingUnit): Column => ({
  id: 'max',
  name: t('status_sensor_table_max'),
  ...readingSort((row) => row.max, unit),
  cell: (row) => (
    <span className={readingClass(row, row.max)}>
      {shown(row, row.max, unit)}
    </span>
  ),
  right: true,
});

// As ratios every threshold is 1,00x - the column only for staff's mV / Ω.
const thresholdColumn = (t: TFunction, unit: ReadingUnit): Column => ({
  id: 'threshold',
  omit: unit === 'ratio',
  name: t('status_sensor_table_threshold'),
  selector: (row) => row.threshold ?? -Infinity,
  sortable: true,
  sortFunction: byNumber((row) => row.threshold),
  cell: (row) => (
    <span className="sensor-list-muted">
      {row.disabled
        ? t('status_sensor_table_disabled')
        : formatThreshold(row.threshold, { unit, pulldown: row.pulldown })}
    </span>
  ),
  right: true,
});

/** The columns of SensorListTable in the shown unit. */
export const sensorListColumns = (t: TFunction, testId: string, unit: ReadingUnit): Column[] => [
  sensorColumn(t, testId),
  valueColumn(t, testId, unit),
  maxColumn(t, unit),
  thresholdColumn(t, unit),
];
