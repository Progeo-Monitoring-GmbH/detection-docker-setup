import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import DonutChart from '../components/ui/kit/DonutChart';
import PanelCard from '../components/ui/kit/PanelCard';
import { CATEGORICAL, OTHER } from '../styles/chartTheme';
import { getProjectTypeLabel } from './projectType';
import {
  statusSlices,
  type DeviceStatisticsSection,
  type displayedCounts,
} from './deviceStatisticsData';
import { ChartOrPlaceholder } from './DeviceStatisticsSections';

/* The two donuts of the device statistics (DeviceStatisticsView.tsx). */

type Counts = ReturnType<typeof displayedCounts>;

/** Device types in the chart theme's fixed order - never cycled: the rest is "Other" grey. */
const pieColor = (index: number) => CATEGORICAL[index] ?? OTHER;

/**
 * The by-type breakdown: the tables per project type (only types with
 * devices) and the donut's slices.
 */
export const typeBreakdown = (
  t: TFunction,
  typeRows: Counts['typeRows'],
  byType: DeviceStatisticsSection | undefined,
) => {
  // by_type is keyed by the locations' project type (PROJECT_TYPE_CHOICES
  // value as text, "unknown" without one) - shown with the brand labels.
  const typeLabel = (type: string) =>
    getProjectTypeLabel(
      t,
      type === 'unknown' ? 0 : Number(type),
      typeRows.find((row) => row.type === type)?.label,
    );

  const typeGroups = typeRows
    .map((row) => ({
      type: row.type,
      label: typeLabel(row.type),
      rows: byType?.devices.by_type[row.type] ?? [],
    }))
    .filter((group) => group.rows.length > 0);

  const typeSlices = typeRows.map((row, index) => ({
    key: row.type,
    label: typeLabel(row.type),
    count: row.count,
    color: pieColor(index),
  }));

  return { typeGroups, typeSlices };
};

type DonutProps = Parameters<typeof DonutChart>[0];

/** One donut in its panel - the placeholder until there are counts. */
const ChartPanel = ({
  title,
  testId,
  chartTestId,
  hasCounts,
  loading,
  ...donut
}: {
  title: string;
  testId: string;
  chartTestId: string;
  hasCounts: boolean;
  loading: boolean;
} & Pick<DonutProps, 'slices' | 'onSelect' | 'selectTitle'>) => {
  const { t } = useTranslation();
  return (
    <PanelCard title={title} testId={testId}>
      <ChartOrPlaceholder
        hasCounts={hasCounts}
        loading={loading}
        emptyTestId={`${chartTestId}-empty`}
      >
        <DonutChart
          emptyLabel={t('device_stats_empty')}
          centerLabel={t('device_stats_kpi_devices')}
          ariaLabel={title}
          testId={chartTestId}
          {...donut}
        />
      </ChartOrPlaceholder>
    </PanelCard>
  );
};

/** Devices by project type and by status - a slice opens its list. */
export const StatisticsCharts = ({
  typeSlices,
  totals,
  hasCounts,
  loading,
  onTypeSelect,
  onStatusSelect,
}: {
  typeSlices: ReturnType<typeof typeBreakdown>['typeSlices'];
  totals: Counts['totals'];
  hasCounts: boolean;
  loading: boolean;
  onTypeSelect: (type: string) => void;
  onStatusSelect: (key: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="device-stats-grid">
      <ChartPanel
        title={t('device_stats_by_type_title')}
        testId="device-stats-by-type"
        chartTestId="device-stats-type-chart"
        hasCounts={hasCounts}
        loading={loading}
        slices={typeSlices}
        onSelect={onTypeSelect}
        selectTitle={t('device_stats_type_open')}
      />
      <ChartPanel
        title={t('device_stats_status_title')}
        testId="device-stats-status"
        chartTestId="device-stats-status-chart"
        hasCounts={hasCounts}
        loading={loading}
        slices={statusSlices(t, totals)}
        onSelect={onStatusSelect}
        selectTitle={t('device_stats_status_open')}
      />
    </div>
  );
};
