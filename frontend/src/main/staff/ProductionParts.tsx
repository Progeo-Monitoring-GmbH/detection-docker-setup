import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { CheckLg, ExclamationTriangle, Wrench } from 'react-bootstrap-icons';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import { useAirtableEnabled } from '../../../hooks/usePermissions';
import {
  FullscreenButton,
  FullscreenFrame,
  useFullscreen,
} from '../../components/ui/kit/Fullscreen';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import PillSelect from '../../components/ui/kit/PillSelect';
import SearchableDataTable from '../../components/ui/kit/SearchableDataTable';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { formatDate } from '../dateFormat';
import { ACCENT, baseLayout, plotConfig, SERIES } from './chartTheme';
import {
  formatMeters,
  orderLabel,
  type FlaggedEntry,
  type ProductionOrder,
  type ProductionOverview,
  type ProductionRoll,
} from './production';
import {
  flaggedColumns,
  orderColumns,
  rollColumns,
  type DecideQs,
} from './productionColumns';

const ALL = 'all';
const CHART_HEIGHT = 260;

/** The search labels shared by the page's tables. */
const tableLabels = (t: TFunction) => ({
  placeholder: t('pr_search'),
  count: (shown: number, total: number) =>
    t('pr_search_count', { shown, total }),
  noMatches: t('pr_no_matches'),
});

/** The meters per day: measuring band and lead cable side by side. */
const MetersChart = ({ data }: { data: ProductionOverview }) => {
  const { t, i18n } = useTranslation();
  const days = data.tage.map((day) => day.datum);
  const labels = data.tage.map((day) =>
    formatDate(day.datum, 'weekdayDayMonth'),
  );
  const hover = (kind: string) =>
    `%{customdata[0]}<br>${kind}: <b>%{y:.1f} m</b><br>${t('pr_chart_sensors')}: %{customdata[1]}<extra></extra>`;
  const custom = data.tage.map((day, index) => [labels[index], day.sensoren]);
  return (
    <PlotlyTouchScroll>
      <Plot
        data={[
          {
            type: 'bar',
            name: t('pr_messband'),
            x: days,
            y: data.tage.map((day) => day.messband_m),
            marker: { color: SERIES },
            customdata: custom,
            hovertemplate: hover(t('pr_messband')),
          },
          {
            type: 'bar',
            name: t('pr_vorlauf'),
            x: days,
            y: data.tage.map((day) => day.vorlauf_m),
            marker: { color: ACCENT },
            customdata: custom,
            hovertemplate: hover(t('pr_vorlauf')),
          },
        ]}
        layout={baseLayout(CHART_HEIGHT, {
          barmode: 'group',
          showlegend: true,
          legend: { orientation: 'h', x: 0, y: 1.12 },
          margin: { l: 8, r: 12, t: 28, b: 8 },
          separators: i18n.language.startsWith('de') ? ',.' : '.,',
          xaxis: { type: 'category', tickvals: days, ticktext: labels },
          yaxis: { title: { text: t('pr_meters') }, rangemode: 'tozero' },
        })}
        config={plotConfig}
        style={{ width: '100%' }}
        useResizeHandler
      />
    </PlotlyTouchScroll>
  );
};

/** The meters chart in its own panel, which can go fullscreen. */
export const MetersChartPanel = ({ data }: { data: ProductionOverview }) => {
  const { t } = useTranslation();
  const chartFullscreen = useFullscreen();
  return (
    <FullscreenFrame state={chartFullscreen}>
      <PanelCard
        title={t('pr_chart_title', { days: data.tage.length })}
        testId="production-chart"
        foldable={false}
        actions={
          <FullscreenButton
            state={chartFullscreen}
            testId="production-chart-fullscreen"
          />
        }
      >
        <MetersChart data={data} />
      </PanelCard>
    </FullscreenFrame>
  );
};

/** The KPI tiles of the figures: today's meters, the counts of the orders. */
export const productionKpis = (
  counts: ProductionOverview['kennzahlen'],
  t: TFunction,
  locale: string,
) => [
  {
    label: t('pr_kpi_band_today'),
    value: formatMeters(counts.messband_heute_m, locale),
    note: t('pr_kpi_sensors_today', { count: counts.sensoren_heute }),
    testId: 'production-kpi-messband',
  },
  {
    label: t('pr_kpi_lead_today'),
    value: formatMeters(counts.vorlauf_heute_m, locale),
    testId: 'production-kpi-vorlauf',
  },
  {
    label: t('pr_kpi_recorded'),
    value: `${counts.erfasst} / ${counts.gesamt}`,
    testId: 'production-kpi-erfasst',
  },
  {
    label: t('pr_kpi_bad'),
    value: String(counts.fehler),
    valueColor: counts.fehler ? 'var(--pr-bad)' : undefined,
    testId: 'production-kpi-fehler',
  },
  {
    label: t('pr_kpi_warnings'),
    value: String(counts.warnungen),
    valueColor: counts.warnungen ? 'var(--pr-warn)' : undefined,
    testId: 'production-kpi-warnungen',
  },
  {
    label: t('pr_kpi_qs_open'),
    value: String(counts.qs_offen),
    testId: 'production-kpi-qs_offen',
  },
  {
    label: t('pr_kpi_orders'),
    value: String(counts.auftraege),
    testId: 'production-kpi-auftraege',
  },
];

type OrderChoice = {
  data: ProductionOverview | null;
  order: string | null;
  setOrder: (order: string | null) => void;
};

/** The page's header: the order filter and Airtable's failure. */
export const ProductionHeader = ({ data, order, setOrder }: OrderChoice) => {
  const { t } = useTranslation();
  // Without Airtable configured its failure is no news.
  const airtable = useAirtableEnabled();
  return (
    <PanelCard
      title={t('pr_title')}
      testId="production-header"
      actions={
        <PillSelect
          label={t('pr_col_order')}
          options={[
            { value: ALL, label: t('pr_all_orders') },
            ...(data?.auftraege ?? []).map((row) => ({
              value: row.id,
              label: orderLabel(row),
            })),
            // The chosen order stays selectable while it has nothing to show.
            ...(order && !data?.auftraege.some((row) => row.id === order)
              ? [{ value: order, label: order }]
              : []),
          ]}
          value={order ?? ALL}
          onChange={(value) => setOrder(value === ALL ? null : value)}
          testId="production-order"
        />
      }
    >
      <div className="staff-insights-subtitle">{t('pr_subtitle')}</div>
      {airtable && data?.airtable_fehler && (
        <div
          className="pr-airtable-error"
          data-testid="production-airtable-error"
        >
          <ExclamationTriangle size={13} /> {t('pr_airtable_error')}
        </div>
      )}
    </PanelCard>
  );
};

type QsDecision = { busy: boolean; decide: DecideQs };

/** The QS buttons for the selected sensors - or a hint while none is selected. */
const BulkActions = ({
  selectedIds,
  testId,
  busy,
  decide,
}: QsDecision & { selectedIds: string[]; testId: string }) => {
  const { t } = useTranslation();
  if (!selectedIds.length) {
    return <span className="small text-muted">{t('pr_qs_hint')}</span>;
  }
  return (
    <span className="pr-bulk">
      <span className="small">
        {t('pr_selected', { count: selectedIds.length })}
      </span>
      <PillButton
        label={t('pr_qs_set_ok')}
        icon={<CheckLg size={12} />}
        variant="accent"
        disabled={busy}
        onClick={() => decide(selectedIds, 'OK')}
        testId={`${testId}-ok`}
      />
      <PillButton
        label={t('pr_qs_set_rework')}
        icon={<Wrench size={12} />}
        variant="ghost"
        disabled={busy}
        onClick={() => decide(selectedIds, 'Nacharbeit')}
        testId={`${testId}-rework`}
      />
    </span>
  );
};

/**
 * The table's row selection - only released sensors, drafts have no QS
 * check yet (their checkbox is disabled). Both panels share the page's
 * selection: a change in one keeps what is selected in the other.
 */
const qsSelection = (
  selected: Set<string>,
  setSelected: (selected: Set<string>) => void,
) => ({
  rowKey: (row: FlaggedEntry) => row.sensor_record_id,
  selected,
  onChange: setSelected,
  isSelectable: (row: FlaggedEntry) => row.blatt != null,
  toggleOnRowClick: false,
});

/** The selected sensors of these rows (not those of the other panel). */
const selectedOf = (rows: FlaggedEntry[], selected: Set<string>) =>
  rows
    .filter((row) => row.blatt != null && selected.has(row.sensor_record_id))
    .map((row) => row.sensor_record_id);

type FlaggedPanelProps = QsDecision & {
  kind: 'bad' | 'warning';
  rows: FlaggedEntry[];
  title: string;
  hint: string;
  testId: string;
  selected: Set<string>;
  setSelected: (selected: Set<string>) => void;
};

/** A panel of the sensors with bad values or with warnings, selectable for the QS check. */
export const FlaggedPanel = ({
  kind,
  rows,
  title,
  hint,
  testId,
  selected,
  setSelected,
  busy,
  decide,
}: FlaggedPanelProps) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const columns = useMemo(
    () => flaggedColumns(kind, t, locale, busy, decide),
    [kind, t, locale, busy, decide],
  );
  return (
    <PanelCard title={title} testId={`${testId}-panel`}>
      <div className="staff-insights-subtitle mb-2">{hint}</div>
      <SearchableDataTable
        columns={columns}
        data={rows}
        testId={testId}
        labels={tableLabels(t)}
        selection={qsSelection(selected, setSelected)}
        toolbar={
          <BulkActions
            selectedIds={selectedOf(rows, selected)}
            testId={testId}
            busy={busy}
            decide={decide}
          />
        }
        defaultSortFieldId="erfasst_am"
        defaultSortAsc={false}
        pagination
        paginationPerPage={25}
        mobileColumns={['sensor', 'qs', 'actions']}
        columnWidthsKey={testId}
        noDataComponent={
          <div className="progeo-table-empty">{t('pr_none_flagged')}</div>
        }
      />
    </PanelCard>
  );
};

/** The orders; a click on one filters the page by it (again: all orders). */
export const OrdersPanel = ({
  orders,
  order,
  setOrder,
}: Omit<OrderChoice, 'data'> & { orders: ProductionOrder[] }) => {
  const { t } = useTranslation();
  const columns = useMemo(() => orderColumns(t), [t]);
  return (
    <PanelCard title={t('pr_orders_title')} testId="production-orders-panel">
      <SearchableDataTable
        columns={columns}
        data={orders}
        testId="production-orders"
        labels={tableLabels(t)}
        onRowClicked={(row) => setOrder(row.id === order ? null : row.id)}
        pointerOnHover
        mobileColumns={['auftrag', 'fortschritt']}
        columnWidthsKey="production_orders"
        noDataComponent={
          <div className="progeo-table-empty">{t('pr_no_orders')}</div>
        }
      />
    </PanelCard>
  );
};

/** The rolls of measuring band and lead cable and what is left of them. */
export const RollsPanel = ({ rolls }: { rolls: ProductionRoll[] }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const columns = useMemo(() => rollColumns(t, locale), [locale, t]);
  return (
    <PanelCard title={t('pr_rolls_title')} testId="production-rolls-panel">
      <SearchableDataTable
        columns={columns}
        data={rolls}
        testId="production-rolls"
        labels={tableLabels(t)}
        pagination
        paginationPerPage={25}
        mobileColumns={['nummer', 'rest']}
        columnWidthsKey="production_rolls"
        noDataComponent={
          <div className="progeo-table-empty">{t('pr_no_rolls')}</div>
        }
      />
    </PanelCard>
  );
};
