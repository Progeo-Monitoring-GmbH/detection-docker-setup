import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider';
import DonutChart from '../components/ui/kit/DonutChart';
import KpiStrip from '../components/ui/kit/KpiStrip';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { staffFlags } from './access';
import { getProjectTypeLabel } from './projectType';
import NotificationLocationsPanel from './NotificationLocationsPanel';
import './DeviceStatisticsView.css';
import { CATEGORICAL, OTHER } from '../styles/chartTheme';
import {
  displayedCounts,
  kpiTiles,
  sectionOptions,
  statusSlices,
  type StatsSection,
} from './deviceStatisticsData';
import {
  usePurgeToggle,
  useScrollToType,
  useSelectionDelete,
  useStatisticsSections,
} from './useDeviceStatistics';
import {
  ChartOrPlaceholder,
  SectionLists,
  StatisticsHeader,
} from './DeviceStatisticsSections';

/** Device types in the chart theme's fixed order - never cycled: the rest is "Other" grey. */
const pieColor = (index: number) => CATEGORICAL[index] ?? OTHER;

/**
 * Staff statistics of all devices and locations (sidebar: Device statistics):
 * totals, the breakdown by device type and the lists that need attention -
 * devices without a chip ID, without a measurement in the last 24 h, without
 * measure points at their location or dead, plus unused/dead locations and
 * locations without measure points. Data comes from GET /v1/status/device_statistics/.
 * Below: the notification switch per location (NotificationLocationsPanel, live, not cached).
 */
const DeviceStatisticsView = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { isStaffOrSuperuser: isStaff, isSuperuser } = staffFlags(auth?.user);

  const [section, setSection] = useState<StatsSection>('by_type');
  const data = useStatisticsSections(isStaff, section);
  const { sections, current, loading, error, progress } = data;
  const setScrollToType = useScrollToType(isStaff, section, sections.by_type);
  const selection = useSelectionDelete(data.rebuild);
  const { purgeBusy, togglePurgeable } = usePurgeToggle();

  if (!isStaff) {
    return (
      <div
        className="text-muted py-5 text-center"
        data-testid="page-device-statistics"
      >
        {t('device_stats_staff_only')}
      </div>
    );
  }

  const busy = () => loading || data.inFlight.current || selection.deleting;

  const chooseSection = (next: StatsSection) => {
    if (busy() || next === section) {
      return;
    }
    selection.clearSelection();
    setSection(next);
  };

  /** Pie slice/legend: open the by-type tab and scroll to that type's table. */
  const openTypeTable = (type: string) => {
    if (busy()) {
      return;
    }
    setScrollToType(type);
    if (section !== 'by_type') {
      selection.clearSelection();
      setSection('by_type');
    }
  };

  const refresh = () => {
    if (busy()) {
      return;
    }
    // A new chunked build replaces the cached snapshot; the tab effect then
    // fetches the current section from it.
    selection.clearSelection();
    data.rebuild();
  };

  const deleteSelected = () => {
    if (busy() || selection.selected.length === 0) {
      return;
    }
    selection.setConfirmDelete(true);
  };

  const { totals, hasTotals, generatedAt, typeRows, hasCounts } =
    displayedCounts(current, sections.overview ?? null, progress);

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
      rows: sections.by_type?.devices.by_type[row.type] ?? [],
    }))
    .filter((group) => group.rows.length > 0);

  const typeSlices = typeRows.map((row, index) => ({
    key: row.type,
    label: typeLabel(row.type),
    count: row.count,
    color: pieColor(index),
  }));

  return (
    <div className="device-stats" data-testid="page-device-statistics">
      <StatisticsHeader
        generatedAt={generatedAt}
        selectedCount={selection.selected.length}
        loading={loading}
        deleting={selection.deleting}
        progress={progress}
        error={error}
        onDeleteSelected={deleteSelected}
        onRefresh={refresh}
      />

      <KpiStrip tiles={kpiTiles(t, totals, hasTotals)} testId="device-stats-kpis" />

      <div className="device-stats-grid">
        <PanelCard
          title={t('device_stats_by_type_title')}
          testId="device-stats-by-type"
        >
          <ChartOrPlaceholder
            hasCounts={hasCounts}
            loading={loading}
            emptyTestId="device-stats-type-chart-empty"
          >
            <DonutChart
              emptyLabel={t('device_stats_empty')}
              slices={typeSlices}
              centerLabel={t('device_stats_kpi_devices')}
              ariaLabel={t('device_stats_by_type_title')}
              onSelect={openTypeTable}
              selectTitle={t('device_stats_type_open')}
              testId="device-stats-type-chart"
            />
          </ChartOrPlaceholder>
        </PanelCard>
        <PanelCard
          title={t('device_stats_status_title')}
          testId="device-stats-status"
        >
          <ChartOrPlaceholder
            hasCounts={hasCounts}
            loading={loading}
            emptyTestId="device-stats-status-chart-empty"
          >
            <DonutChart
              emptyLabel={t('device_stats_empty')}
              slices={statusSlices(t, totals)}
              centerLabel={t('device_stats_kpi_devices')}
              ariaLabel={t('device_stats_status_title')}
              // Online/offline: the 24 h lists, dead: the dead devices.
              onSelect={(key) =>
                chooseSection(key === 'dead' ? 'dead' : 'measured')
              }
              selectTitle={t('device_stats_status_open')}
              testId="device-stats-status-chart"
            />
          </ChartOrPlaceholder>
        </PanelCard>
      </div>

      <PanelCard
        testId="device-stats-lists"
        title={t('device_stats_lists_title')}
        actions={
          <SegmentedControl
            options={sectionOptions(t)}
            value={section}
            onChange={(value) => chooseSection(value as StatsSection)}
            disabled={loading || selection.deleting}
            testId="device-stats-section"
          />
        }
      >
        <SectionLists
          section={section}
          current={current}
          typeGroups={typeGroups}
          isSuperuser={isSuperuser}
          selectionEpoch={selection.selectionEpoch}
          selectionHandler={selection.selectionHandler}
          togglePurgeable={togglePurgeable}
          purgeBusy={purgeBusy}
          progress={progress}
          loading={loading}
          error={error}
          hasOverview={Boolean(sections.overview)}
        />
      </PanelCard>

      <NotificationLocationsPanel />

      <ConfirmDialog
        show={selection.confirmDelete}
        title={t('device_stats_delete_title')}
        message={t('device_stats_delete_message', {
          devices: selection.selectedDevices.length,
          locations: selection.selectedLocations.length,
        })}
        confirmLabel={t('device_stats_delete_confirm')}
        cancelLabel={t('heat_limit_cancel')}
        onConfirm={selection.performDelete}
        onCancel={() => selection.setConfirmDelete(false)}
        confirming={selection.deleting}
        testId="device-stats-delete-confirm"
      />
    </div>
  );
};

export default DeviceStatisticsView;
