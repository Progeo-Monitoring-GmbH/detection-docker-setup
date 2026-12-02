import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider';
import KpiStrip from '../components/ui/kit/KpiStrip';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { staffFlags } from './access';
import NotificationLocationsPanel from './NotificationLocationsPanel';
import './DeviceStatisticsView.css';
import {
  displayedCounts,
  kpiTiles,
  sectionOptions,
  type StatsSection,
} from './deviceStatisticsData';
import {
  usePurgeToggle,
  useScrollToType,
  useSelectionDelete,
  useStatisticsSections,
} from './useDeviceStatistics';
import {
  SectionLists,
  StatisticsHeader,
  type SectionListsProps,
} from './DeviceStatisticsSections';
import { StatisticsCharts, typeBreakdown } from './DeviceStatisticsCharts';

type Selection = ReturnType<typeof useSelectionDelete>;

/**
 * The page's navigation and actions - each waits while a load, a build or a
 * delete is running (busy).
 */
const statisticsActions = ({
  busy,
  section,
  setSection,
  setScrollToType,
  selection,
  rebuild,
}: {
  busy: () => boolean;
  section: StatsSection;
  setSection: (section: StatsSection) => void;
  setScrollToType: (type: string) => void;
  selection: Selection;
  rebuild: () => void;
}) => ({
  chooseSection: (next: StatsSection) => {
    if (busy() || next === section) {
      return;
    }
    selection.clearSelection();
    setSection(next);
  },
  /** Pie slice/legend: open the by-type tab and scroll to that type's table. */
  openTypeTable: (type: string) => {
    if (busy()) {
      return;
    }
    setScrollToType(type);
    if (section !== 'by_type') {
      selection.clearSelection();
      setSection('by_type');
    }
  },
  refresh: () => {
    if (busy()) {
      return;
    }
    // A new chunked build replaces the cached snapshot; the tab effect then
    // fetches the current section from it.
    selection.clearSelection();
    rebuild();
  },
  deleteSelected: () => {
    if (busy() || selection.selected.length === 0) {
      return;
    }
    selection.setConfirmDelete(true);
  },
});

/** Asks before the selected devices and locations are deleted. */
const DeleteSelectionConfirm = ({ selection }: { selection: Selection }) => {
  const { t } = useTranslation();
  return (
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
  );
};

/** The tabbed lists that need attention. */
const ListsPanel = ({
  onChoose,
  disabled,
  ...lists
}: SectionListsProps & {
  onChoose: (section: StatsSection) => void;
  disabled: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard
      testId="device-stats-lists"
      title={t('device_stats_lists_title')}
      actions={
        <SegmentedControl
          options={sectionOptions(t)}
          value={lists.section}
          onChange={(value) => onChoose(value as StatsSection)}
          disabled={disabled}
          testId="device-stats-section"
        />
      }
    >
      <SectionLists {...lists} />
    </PanelCard>
  );
};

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

  const { chooseSection, openTypeTable, refresh, deleteSelected } = statisticsActions({
    busy: () => loading || data.inFlight.current || selection.deleting,
    section,
    setSection,
    setScrollToType,
    selection,
    rebuild: data.rebuild,
  });

  const { totals, hasTotals, generatedAt, typeRows, hasCounts } =
    displayedCounts(current, sections.overview ?? null, progress);
  const { typeGroups, typeSlices } = typeBreakdown(t, typeRows, sections.by_type);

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

      <StatisticsCharts
        typeSlices={typeSlices}
        totals={totals}
        hasCounts={hasCounts}
        loading={loading}
        onTypeSelect={openTypeTable}
        // Online/offline: the 24 h lists, dead: the dead devices.
        onStatusSelect={(key) => chooseSection(key === 'dead' ? 'dead' : 'measured')}
      />

      <ListsPanel
        onChoose={chooseSection}
        disabled={loading || selection.deleting}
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

      <NotificationLocationsPanel />

      <DeleteSelectionConfirm selection={selection} />
    </div>
  );
};

export default DeviceStatisticsView;
