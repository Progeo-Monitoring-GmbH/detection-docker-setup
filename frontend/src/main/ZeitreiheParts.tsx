import type { TFunction } from 'i18next';
import DataTable, { type TableColumn } from 'react-data-table-component';
import { useTranslation } from 'react-i18next';
import { PercentCell } from '../components/device/SensorChangesPanel';
import {
  formatMv,
  formatRatio,
  formatReading,
  formatThreshold,
  type ReadingUnit,
} from '../components/device/readingUnit';
import PillButton from '../components/ui/kit/PillButton';
import { progeoTableStyles } from '../components/ui/kit/SearchableDataTable';
import type { ZeitreiheSensor } from './zeitreiheSensors';

/** Rows per page of each table. */
const TABLE_PAGE = 8;

const MUTED = '#8B8383';

/** A plotted sensor: its line colour; a filled ring otherwise. */
const SensorSwatch = ({ color }: { color: string | null }) => (
  <span
    aria-hidden="true"
    className={`zeitreihe-swatch${color ? '' : ' zeitreihe-swatch--empty'}`}
    style={color ? { background: color } : undefined}
  />
);

/** The sensor column: its swatch, its label (gray when disabled), the "selected" badge. */
const SensorCell = ({
  sensor,
  color,
  primary,
  t,
}: {
  sensor: ZeitreiheSensor;
  color: string | null;
  primary: boolean;
  t: TFunction;
}) => (
  <span data-tag="allowRowEvents" className="zeitreihe-sensor-cell">
    <SensorSwatch color={color} />
    <span
      data-tag="allowRowEvents"
      className={
        sensor.disabled
          ? 'zeitreihe-sensor-label zeitreihe-sensor-label--disabled'
          : 'zeitreihe-sensor-label'
      }
      title={
        sensor.disabled
          ? t('status_sensor_table_disabled_hint')
          : undefined
      }
    >
      {sensor.label}
    </span>
    {primary && (
      <span
        data-tag="allowRowEvents"
        className="zeitreihe-selected-badge"
        data-testid="zeitreihe-selected-badge"
      >
        {t('status_zeitreihe_selected')}
      </span>
    )}
  </span>
);

/** The peak column - its threshold as tooltip (not for the ratio, which is relative to it). */
const MaxCell = ({
  sensor,
  readingUnit,
  t,
}: {
  sensor: ZeitreiheSensor;
  readingUnit: ReadingUnit;
  t: TFunction;
}) => (
  <span
    data-tag="allowRowEvents"
    title={
      sensor.threshold != null && readingUnit !== 'ratio'
        ? t('status_zeitreihe_threshold_of', {
            value: formatThreshold(sensor.threshold, { unit: readingUnit }),
          })
        : undefined
    }
    className={`zeitreihe-number${sensor.triggered ? ' zeitreihe-number--over' : ''}`}
  >
    {formatReading(sensor.max, { unit: readingUnit, threshold: sensor.threshold })}
  </span>
);

/** The columns of the three tables. */
export const zeitreiheColumns = ({
  t,
  readingUnit,
  colorOf,
  primaryId,
}: {
  t: TFunction;
  readingUnit: ReadingUnit;
  colorOf: (id: string) => string | null;
  primaryId: string | null;
}): TableColumn<ZeitreiheSensor>[] => [
  {
    id: 'sensor',
    name: t('status_zeitreihe_col_sensor'),
    selector: (sensor) => sensor.sensorId,
    sortable: true,
    grow: 2,
    cell: (sensor) => (
      <SensorCell
        sensor={sensor}
        color={colorOf(sensor.id)}
        primary={sensor.id === primaryId}
        t={t}
      />
    ),
  },
  {
    id: 'max',
    name: t('status_zeitreihe_col_max'),
    // Customers: the ratio to the threshold; staff may pick mV / Ω.
    selector: (sensor) => (readingUnit === 'ratio' ? sensor.peakRatio : sensor.max),
    sortable: true,
    right: true,
    cell: (sensor) => <MaxCell sensor={sensor} readingUnit={readingUnit} t={t} />,
  },
  {
    id: 'range',
    name: t('status_zeitreihe_col_range'),
    selector: (sensor) => (readingUnit === 'ratio' ? sensor.rangeRatio : sensor.range),
    sortable: true,
    right: true,
    cell: (sensor) => <RangeCell sensor={sensor} readingUnit={readingUnit} />,
  },
  {
    id: 'trend',
    name: t('status_zeitreihe_col_trend'),
    selector: (sensor) => sensor.trend ?? 0,
    sortable: true,
    right: true,
    cell: (sensor) => <PercentCell percent={sensor.trend} change={sensor.max - sensor.min} />,
  },
];

/** The sensor's span (max − min) in the chosen unit. */
const RangeCell = ({ sensor, readingUnit }: { sensor: ZeitreiheSensor; readingUnit: ReadingUnit }) => (
  <span data-tag="allowRowEvents" className="zeitreihe-number">
    {/* A span of resistances isn't linear - staff's Ω mode shows it in mV. */}
    {readingUnit === 'ratio'
      ? formatRatio(sensor.threshold != null ? sensor.rangeRatio : null)
      : formatMv(sensor.range)}
  </span>
);

/**
 * The plotted series: the shown sensors in their colours - and a hovered
 * table row of a sensor that isn't plotted, drawn as a muted preview.
 */
export const zeitreiheSeries = (
  shownIds: string[],
  byId: Map<string, ZeitreiheSensor>,
  colorOf: (id: string) => string | null,
  highlighted: string | null,
) => {
  const previewId =
    highlighted && !shownIds.includes(highlighted) ? highlighted : null;
  const preview = previewId ? byId.get(previewId) : undefined;
  return [
    ...shownIds.flatMap((id) => {
      const sensor = byId.get(id);
      return sensor ? [{ ...sensor, color: colorOf(id) ?? undefined }] : [];
    }),
    ...(preview ? [{ ...preview, color: MUTED, preview: true }] : []),
  ];
};

/** The panel head: how many are shown, "Nur ausgelöste", "Zurücksetzen", "Glättung". */
export const ZeitreiheActions = ({
  shown,
  total,
  triggered,
  onlyTriggered,
  onToggleOnlyTriggered,
  customized,
  onReset,
  smooth,
  onToggleSmooth,
}: {
  shown: number;
  total: number;
  triggered: number;
  onlyTriggered: boolean;
  onToggleOnlyTriggered: () => void;
  customized: boolean;
  onReset: () => void;
  smooth: boolean;
  onToggleSmooth: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <span className="zeitreihe-muted" data-testid="zeitreihe-shown">
        {t('status_zeitreihe_shown', { shown, total })}
      </span>
      <PillButton
        testId="zeitreihe-only-triggered"
        variant={onlyTriggered ? 'accent' : 'ghost'}
        label={t('status_zeitreihe_only_triggered', { count: triggered })}
        disabled={triggered === 0}
        onClick={onToggleOnlyTriggered}
      />
      {customized && (
        <PillButton
          testId="zeitreihe-reset"
          variant="ghost"
          label={t('status_zeitreihe_reset')}
          onClick={onReset}
        />
      )}
      <PillButton
        testId="zeitreihe-smooth"
        variant={smooth ? 'accent' : 'ghost'}
        label={t('status_zeitreihe_smooth')}
        title={t('status_zeitreihe_smooth_hint')}
        onClick={onToggleSmooth}
      />
    </>
  );
};

/** One of the linked tables: its title and count, its hint - and its rows. */
export const ZeitreiheTable = ({
  kind,
  hint,
  data,
  columns,
  highlighted,
  onToggle,
  onHighlight,
}: {
  kind: string;
  hint: string;
  data: ZeitreiheSensor[];
  columns: TableColumn<ZeitreiheSensor>[];
  highlighted: string | null;
  onToggle: (id: string) => void;
  onHighlight: (id: string | null) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div data-testid={`zeitreihe-${kind}`} className="zeitreihe-table">
      <div className="d-flex align-items-baseline gap-2">
        <span className="zeitreihe-table-title">
          {t(`status_zeitreihe_${kind}_title`)}
        </span>
        <span className="zeitreihe-muted" data-testid={`zeitreihe-${kind}-count`}>
          {data.length}
        </span>
      </div>
      <div className="zeitreihe-hint zeitreihe-hint--table">{hint}</div>
      {data.length === 0 ? (
        <div className="zeitreihe-table-empty" data-testid={`zeitreihe-${kind}-empty`}>
          {t('status_zeitreihe_table_empty')}
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={data}
          keyField="id"
          customStyles={progeoTableStyles}
          dense
          highlightOnHover
          pointerOnHover
          pagination={data.length > TABLE_PAGE}
          paginationPerPage={TABLE_PAGE}
          paginationComponentOptions={{ noRowsPerPage: true }}
          conditionalRowStyles={[
            {
              when: (sensor) => sensor.id === highlighted,
              style: { backgroundColor: 'rgba(11, 54, 89, .08)' },
            },
          ]}
          onRowClicked={(sensor) => onToggle(sensor.id)}
          onRowMouseEnter={(sensor) => onHighlight(sensor.id)}
          onRowMouseLeave={() => onHighlight(null)}
        />
      )}
    </div>
  );
};
