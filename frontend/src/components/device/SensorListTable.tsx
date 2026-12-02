import { useMemo } from 'react';
import DataTable from 'react-data-table-component';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import { progeoTableStyles } from '../ui/kit/SearchableDataTable';
import { sensorListColumns } from './sensorListColumns';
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

  const columns = useMemo(() => sensorListColumns(t, testId, unit), [t, testId, unit]);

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
