import { useMemo } from 'react';
import DataTable, { type TableColumn } from 'react-data-table-component';
import { useTranslation } from 'react-i18next';
import { childTestId, repeatedTestId } from '../../testIds';
import { progeoTableStyles } from '../ui/kit/SearchableDataTable';
import { byNumberNullsLast } from '../ui/kit/sortNullsLast';
import { formatReading, formatThreshold, mvToOhm, readingRatio, type ReadingUnit } from './readingUnit';
import useReadingUnit from './useReadingUnit';
import './SensorListTable.css';

export type SensorListRow = {
  key: string;
  label: string;
  /** Value at the shown timestamp (the heatmap slider), else the newest. */
  value: number | null;
  /** Highest value of the loaded measurements. */
  max: number | null;
  threshold: number | null;
  /** The device's pulldown code (ProgeoDevice.pull_resistance) - for Ω (staff). */
  pulldown?: number | null;
  /** Switched off: gray, never red (it raises no alarm). */
  disabled?: boolean;
};

type SensorListTableProps = {
  rows: SensorListRow[];
  /** data-testid of the table; each row's sensor cell is "<testId>-row" (key: the row key), its value "<testId>-value". */
  testId?: string;
};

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

/** Rows per page - a page fits below the plan without a long scroll. */
export const SENSOR_PAGE = 15;
const SENSOR_PAGE_OPTIONS = [SENSOR_PAGE, 30, 60, 120];

/**
 * "One row per sensor" (Status tab): next to the smartex heatmap - with the
 * values of the timestamp its slider shows - and as the fallback when a
 * location has no positioned measure points. Sortable by every column.
 */
const SensorListTable = ({ rows, testId = 'sensor-list-table' }: SensorListTableProps) => {
  const { t } = useTranslation();
  const { unit } = useReadingUnit();
  const shown = (row: SensorListRow, value: number | null) =>
    formatReading(value, { unit, threshold: row.threshold, pulldown: row.pulldown });

  const columns = useMemo<TableColumn<SensorListRow>[]>(
    () => [
      {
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
      },
      {
        id: 'value',
        name: t('status_sensor_table_value'),
        selector: (row) => sortKey(row, row.value, unit) ?? -Infinity,
        sortable: true,
        sortFunction: byNumber((row) => sortKey(row, row.value, unit)),
        cell: (row) => (
          <span
            className={readingClass(row, row.value, 'sensor-list-strong')}
            {...repeatedTestId(`${testId}-value`, row.key)}
          >
            {shown(row, row.value)}
          </span>
        ),
        right: true,
      },
      {
        id: 'max',
        name: t('status_sensor_table_max'),
        selector: (row) => sortKey(row, row.max, unit) ?? -Infinity,
        sortable: true,
        sortFunction: byNumber((row) => sortKey(row, row.max, unit)),
        cell: (row) => (
          <span className={readingClass(row, row.max)}>
            {shown(row, row.max)}
          </span>
        ),
        right: true,
      },
      // As ratios every threshold is 1,00x - the column only for staff's mV / Ω.
      {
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
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- shown follows unit
    [t, testId, unit],
  );

  if (rows.length === 0) {
    return (
      <div className="sensor-list-empty" data-testid={childTestId(testId, 'empty')}>
        {t('status_sensor_table_empty')}
      </div>
    );
  }

  return (
    <div className="sensor-list-table" data-testid={testId}>
      <DataTable
        columns={columns}
        data={rows}
        keyField="key"
        customStyles={progeoTableStyles}
        defaultSortFieldId="sensor"
        highlightOnHover
        dense
        // A dm object has hundreds of bands: pages, sorted across all of them.
        pagination={rows.length > SENSOR_PAGE}
        paginationPerPage={SENSOR_PAGE}
        paginationRowsPerPageOptions={SENSOR_PAGE_OPTIONS}
        paginationComponentOptions={{
          rowsPerPageText: t('locations_rows_per_page'),
          rangeSeparatorText: t('locations_range_separator'),
        }}
      />
    </div>
  );
};

export default SensorListTable;
