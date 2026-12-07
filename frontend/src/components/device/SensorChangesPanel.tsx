import { useMemo } from 'react';
import { type TableColumn } from 'react-data-table-component';
import SearchableDataTable from '../ui/kit/SearchableDataTable';
import { CheckLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { SensorChange } from './measurementBands';
import { childTestId } from '../../testIds';
import { byNumberNullsLast } from '../ui/kit/sortNullsLast';
import './SensorChangesPanel.css';
import { MUTED, SEMANTIC } from '../../styles/chartTheme';
import { formatNumber } from '../../main/numberFormat';

/** Rows per page of the table. */
export const CHANGES_PAGE = 10;

const UP_COLOR = SEMANTIC.gain;
const DOWN_COLOR = SEMANTIC.loss;

type SensorChangesPanelProps = {
  /** Biggest first (sensorChanges) - the order until a column is sorted. */
  changes: SensorChange[];
  /** Colours of the change lines in the plot. */
  wpColor: string;
  epColor: string;
  /** Sensors (index) shown in the measurements' second plot - marked. */
  selectedSensors?: number[];
  /** A click on a sensor: show it in (or remove it from) the second plot. */
  onSensorSelect?: (sensor: number) => void;
  /** The hovered sensor (null when left) - marked in the plot. */
  onSensorHover?: (sensor: number | null) => void;
  /** data-testid of the panel; each row's sensor cell is "<testId>-sensor" (key: the sensor index). */
  testId?: string;
};

/** Change in percent of the old value; null when there was none (0). */
export const percentChange = (then: number, now: number): number | null =>
  then === 0 ? null : ((now - then) / Math.abs(then)) * 100;

const formatPercent = (value: number) =>
  `${value > 0 ? '+' : value < 0 ? '−' : '±'}${formatNumber(Math.abs(value), 1)} %`;

/** Ascending, a missing percentage after every number (also when DataTable reverses it). */
const byPercent = byNumberNullsLast<SensorChange>;

const wpPercent = (change: SensorChange) => percentChange(change.wpThen, change.wpNow);
const epPercent = (change: SensorChange) => percentChange(change.epThen, change.epNow);

/** The percentage, plus green and minus red; without an old value the absolute change as a hint. */
export const PercentCell = ({ percent, change }: { percent: number | null; change: number }) =>
  percent == null ? (
    <span className="sensor-changes-muted" title={`${change > 0 ? '+' : ''}${formatNumber(change, 2)}`}>
      –
    </span>
  ) : (
    // Colour and tabular-nums stay inline: SensorChangesPanel.spec finds the
    // values by their tabular-nums style and checks their colour.
    <span
      className="sensor-changes-percent"
      style={{
        color: percent > 0 ? UP_COLOR : percent < 0 ? DOWN_COLOR : MUTED,
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      {formatPercent(percent)}
    </span>
  );

const Swatch = ({ color }: { color: string }) => (
  <span
    aria-hidden="true"
    className="sensor-changes-swatch"
    style={{ background: color }}
  />
);

const tableStyles = {
  table: { style: { backgroundColor: 'transparent' } },
  headRow: { style: { minHeight: '32px', backgroundColor: 'transparent' } },
  headCells: { style: { fontSize: '11.5px', color: MUTED, fontWeight: 500 } },
  rows: { style: { minHeight: '32px', fontSize: '12.5px', backgroundColor: 'transparent' } },
  pagination: { style: { backgroundColor: 'transparent', minHeight: '40px', fontSize: '12px' } },
};

type Column = TableColumn<SensorChange>;

/** The sensor, checked while it is shown in the second plot. */
const sensorColumn = (t: TFunction, testId: string, selectedSensors: number[]): Column => ({
  id: 'sensor',
  name: t('measurement_compare_pair_label'),
  selector: (change) => change.sensor,
  sortable: true,
  cell: (change) => (
    <span data-testid={childTestId(testId, 'sensor')} data-test-key={change.sensor}>
      {t('measurement_compare_pair_label')} {change.sensor + 1}
      {selectedSensors.includes(change.sensor) && <CheckLg className="ms-1 text-primary" size={12} />}
    </span>
  ),
});

/** The change of WP or EP in percent, headed by the colour of its plot line. */
const percentColumn = (
  id: 'wp' | 'ep',
  label: string,
  color: string,
  percent: (change: SensorChange) => number | null,
  absolute: (change: SensorChange) => number,
): Column => ({
  id,
  name: (
    <span>
      <Swatch color={color} />
      {label}
    </span>
  ),
  selector: (change) => percent(change) ?? 0,
  sortable: true,
  sortFunction: byPercent(percent),
  cell: (change) => <PercentCell percent={percent(change)} change={absolute(change)} />,
  right: true,
});

/**
 * The comparison's biggest changes: per sensor the change of WP and EP since
 * then in percent of the old value, sortable, CHANGES_PAGE per page. A click
 * shows the sensor in the measurements' second plot.
 */
const SensorChangesPanel = ({
  changes,
  wpColor,
  epColor,
  selectedSensors = [],
  onSensorSelect,
  onSensorHover,
  testId = 'sensor-changes',
}: SensorChangesPanelProps) => {
  const { t } = useTranslation();

  const columns = useMemo(
    () => [
      sensorColumn(t, testId, selectedSensors),
      percentColumn('wp', t('analyse_compare_col_wp'), wpColor, wpPercent, (change) => change.wpChange),
      percentColumn('ep', t('analyse_compare_col_ep'), epColor, epPercent, (change) => change.epChange),
    ],
    [t, wpColor, epColor, selectedSensors, testId],
  );

  return (
    <div data-testid={testId} className="sensor-changes">
      <div className="sensor-changes-title fw-semibold mb-1">
        {t('analyse_compare_changes_title')}
      </div>
      <div className="sensor-changes-hint text-muted mb-2">
        {t('analyse_compare_changes_hint')}
      </div>
      {changes.length === 0 ? (
        <div className="text-muted" data-testid={childTestId(testId, 'empty')}>
          {t('analyse_compare_changes_empty')}
        </div>
      ) : (
        <SearchableDataTable
          columns={columns}
          data={changes}
          hideSearch
          keyField="sensor"
          customStyles={tableStyles}
          dense
          highlightOnHover
          pointerOnHover={Boolean(onSensorSelect)}
          pagination={changes.length > CHANGES_PAGE}
          paginationPerPage={CHANGES_PAGE}
          paginationRowsPerPageOptions={[CHANGES_PAGE, 25, 50, 100]}
          conditionalRowStyles={[
            {
              when: (change) => selectedSensors.includes(change.sensor),
              style: { backgroundColor: 'rgba(11, 54, 89, .06)' },
            },
          ]}
          onRowClicked={(change) => onSensorSelect?.(change.sensor)}
          onRowMouseEnter={(change) => onSensorHover?.(change.sensor)}
          onRowMouseLeave={() => onSensorHover?.(null)}
        />
      )}
    </div>
  );
};

export default SensorChangesPanel;
