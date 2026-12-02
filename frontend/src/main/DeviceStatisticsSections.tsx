import type { ReactNode } from 'react';
import { Alert, Button, ProgressBar, Spinner } from 'react-bootstrap';
import { ArrowRepeat } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import { repeatedTestId } from '../testIds';
import { formatDate } from './dateFormat';
import { DeviceList, ListSection, LocationList } from './DeviceStatisticsLists';
import type {
  BuildProgress,
  DeviceStatisticsSection,
  SelectedRow,
  StatisticsDevice,
  StatisticsLocation,
  StatsSection,
} from './deviceStatisticsData';

/* The header, the chart placeholders and the tab lists of the device statistics (DeviceStatisticsView.tsx). */

/** "No entries" with the test id of the place it stands in. */
const EmptyNote = ({ testId }: { testId: string }) => {
  const { t } = useTranslation();
  return (
    <div className="small text-muted py-2" data-testid={testId}>
      {t('device_stats_empty')}
    </div>
  );
};

const Waiting = () => {
  const { t } = useTranslation();
  return (
    <div className="d-flex align-items-center gap-2 text-muted py-3">
      <Spinner animation="border" size="sm" />
      {t('ui_loading')}
    </div>
  );
};

/** A chart once there are counts - before: the spinner while loading, else "no entries". */
export const ChartOrPlaceholder = ({
  hasCounts,
  loading,
  emptyTestId,
  children,
}: {
  hasCounts: boolean;
  loading: boolean;
  emptyTestId: string;
  children: ReactNode;
}) => {
  if (hasCounts) {
    return children;
  }
  return loading ? <Waiting /> : <EmptyNote testId={emptyTestId} />;
};

/** The running chunked build: databases scanned, then "merging". */
const BuildProgressInfo = ({ progress }: { progress: BuildProgress }) => {
  const { t } = useTranslation();
  const percent = progress.databases
    ? Math.round((progress.databasesDone / progress.databases) * 100)
    : 0;
  return (
    <div className="mt-2" aria-live="polite" data-testid="device-stats-progress">
      <div className="d-flex justify-content-between small mb-1 device-stats-muted">
        <span>
          {t('device_stats_scanning', {
            done: progress.databasesDone,
            total: progress.databases,
          })}
        </span>
        <span>{percent} %</span>
      </div>
      <ProgressBar
        now={progress.databasesDone}
        max={Math.max(progress.databases, 1)}
        animated={progress.databasesDone < progress.databases}
        className="device-stats-progress"
      />
      {progress.chunksDone === progress.chunks && (
        <div className="small mt-1 device-stats-muted">
          {t('device_stats_merging')}
        </div>
      )}
    </div>
  );
};

type StatisticsHeaderProps = {
  generatedAt: string | null;
  selectedCount: number;
  loading: boolean;
  deleting: boolean;
  progress: BuildProgress | null;
  error: string | null;
  onDeleteSelected: () => void;
  onRefresh: () => void;
};

/** Build time, delete selected and refresh in the header. */
const HeaderActions = ({
  generatedAt,
  selectedCount,
  loading,
  deleting,
  onDeleteSelected,
  onRefresh,
}: Omit<StatisticsHeaderProps, 'progress' | 'error'>) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex align-items-center gap-2 flex-wrap">
      {generatedAt && (
        <span
          className="small text-muted"
          data-testid="device-stats-generated-at"
        >
          {t('device_stats_generated_at', {
            date: formatDate(generatedAt, 'dateTime'),
          })}
        </span>
      )}
      {selectedCount > 0 && (
        <Button
          size="sm"
          variant="outline-danger"
          onClick={onDeleteSelected}
          disabled={loading || deleting}
          data-testid="device-stats-delete-selected"
        >
          {t('device_stats_delete_selected', { count: selectedCount })}
        </Button>
      )}
      <PillButton
        variant="ghost"
        icon={
          loading ? (
            <Spinner animation="border" size="sm" />
          ) : (
            <ArrowRepeat size={14} />
          )
        }
        label={t('device_stats_refresh')}
        onClick={onRefresh}
        disabled={loading || deleting}
        testId="device-stats-refresh"
      />
    </div>
  );
};

export const StatisticsHeader = ({
  progress,
  error,
  ...actions
}: StatisticsHeaderProps) => {
  const { t } = useTranslation();
  return (
    <PanelCard
      testId="device-stats-header"
      title={t('device_stats_title')}
      actions={<HeaderActions {...actions} />}
    >
      <div className="small device-stats-muted">{t('device_stats_hint')}</div>
      {progress && <BuildProgressInfo progress={progress} />}
      {error && (
        <Alert
          variant="danger"
          className="mt-2 mb-0"
          data-testid="device-stats-error"
        >
          {t('device_stats_load_failed')}: {error}
        </Alert>
      )}
    </PanelCard>
  );
};

/** One list of a tab: its selection/test key, title and rows. */
type ListSpec = { key: string; title: string } & (
  | { kind: 'device'; rows: (data: DeviceStatisticsSection) => StatisticsDevice[] }
  | {
      kind: 'location';
      rows: (data: DeviceStatisticsSection) => StatisticsLocation[];
      /** With the "purgeable" column. */
      purge?: boolean;
    }
);

/** The lists of every tab but by_type (that one has a table per type). */
const SECTION_LISTS: Record<Exclude<StatsSection, 'by_type'>, ListSpec[]> = {
  chip_id: [
    {
      key: 'chip-with',
      title: 'device_stats_with_chip_id',
      kind: 'device',
      rows: (data) => data.devices.with_chip_id,
    },
    {
      key: 'chip-without',
      title: 'device_stats_without_chip_id',
      kind: 'device',
      rows: (data) => data.devices.without_chip_id,
    },
  ],
  measured: [
    {
      key: 'measured-yes',
      title: 'device_stats_measured_24h',
      kind: 'device',
      rows: (data) => data.devices.measured_24h,
    },
    {
      key: 'measured-no',
      title: 'device_stats_not_measured_24h',
      kind: 'device',
      rows: (data) => data.devices.not_measured_24h,
    },
  ],
  points: [
    {
      key: 'points',
      title: 'device_stats_missing_points',
      kind: 'device',
      rows: (data) => data.devices.missing_points,
    },
  ],
  dead: [
    {
      key: 'dead',
      title: 'device_stats_dead_devices',
      kind: 'device',
      rows: (data) => data.devices.dead,
    },
  ],
  unused_locations: [
    {
      key: 'unused',
      title: 'device_stats_unused_locations',
      kind: 'location',
      rows: (data) => data.locations.unused_locations ?? [],
      purge: true,
    },
  ],
  locations_missing_points: [
    {
      key: 'missing-points',
      title: 'device_stats_locations_missing_points',
      kind: 'location',
      rows: (data) => data.locations.locations_missing_points ?? [],
      purge: true,
    },
  ],
  dead_locations: [
    {
      key: 'dead-locations',
      title: 'device_stats_dead_locations',
      kind: 'location',
      rows: (data) => data.locations.dead_locations ?? [],
      purge: true,
    },
  ],
  locations_without_gps: [
    {
      key: 'without-gps',
      title: 'device_stats_locations_without_gps',
      kind: 'location',
      rows: (data) => data.locations.locations_without_gps ?? [],
    },
  ],
};

type TypeGroup = { type: string; label: string; rows: StatisticsDevice[] };

export type SectionListsProps = {
  section: StatsSection;
  /** The current tab's response, null until it is there. */
  current: DeviceStatisticsSection | null;
  typeGroups: TypeGroup[];
  isSuperuser: boolean;
  selectionEpoch: number;
  selectionHandler: (
    key: string,
    kind: SelectedRow['kind'],
  ) => (rows: Array<StatisticsDevice | StatisticsLocation>) => void;
  togglePurgeable: (row: StatisticsLocation) => void;
  purgeBusy: Record<number, boolean>;
  progress: BuildProgress | null;
  loading: boolean;
  error: string | null;
  hasOverview: boolean;
};

/** No tab response yet: waiting for the build, loading or nothing there. */
const SectionPending = ({
  progress,
  loading,
  error,
  hasOverview,
}: Pick<SectionListsProps, 'progress' | 'loading' | 'error' | 'hasOverview'>) => {
  const { t } = useTranslation();
  // The lists are sorted and capped over all databases - they come once
  // the build is through.
  if (progress) {
    return (
      <div
        className="d-flex align-items-center gap-2 text-muted py-3"
        data-testid="device-stats-lists-pending"
      >
        <Spinner animation="border" size="sm" />
        {t('device_stats_lists_after_scan')}
      </div>
    );
  }
  // The overview arrives first; its arrival immediately starts the
  // current tab, so show the spinner instead of a one-frame empty state.
  if (loading || (!error && hasOverview)) {
    return <Waiting />;
  }
  return <EmptyNote testId="device-stats-lists-empty" />;
};

/** The by_type tab: one device table per type. */
const TypeGroups = ({
  typeGroups,
  isSuperuser,
  selectionEpoch,
  selectionHandler,
}: Pick<
  SectionListsProps,
  'typeGroups' | 'isSuperuser' | 'selectionEpoch' | 'selectionHandler'
>) => {
  if (!typeGroups.length) {
    return <EmptyNote testId="device-stats-lists-empty" />;
  }
  return (
    <div className="d-flex flex-column gap-3">
      {typeGroups.map((group) => (
        <div
          key={group.type}
          id={`device-stats-type-${group.type}`}
          className="device-stats-type-group"
          {...repeatedTestId('device-stats-type-group', group.type)}
        >
          <div className="device-stats-section-title">
            {group.label}{' '}
            <span className="text-muted">({group.rows.length})</span>
          </div>
          <DeviceList
            rows={group.rows}
            selectable
            showAdminEdit={isSuperuser}
            selectionKey={`by_type-${group.type}-${selectionEpoch}`}
            onSelectionChange={selectionHandler(
              `by_type-${group.type}`,
              'device',
            )}
            testKey={`by-type-${group.type}`}
          />
        </div>
      ))}
    </div>
  );
};

/** The content of the list card for the chosen tab. */
export const SectionLists = (props: SectionListsProps) => {
  const { t } = useTranslation();
  const {
    section,
    current,
    isSuperuser,
    selectionEpoch,
    selectionHandler,
    togglePurgeable,
    purgeBusy,
  } = props;
  if (!current) {
    return <SectionPending {...props} hasOverview={props.hasOverview} />;
  }
  if (section === 'by_type') {
    return <TypeGroups {...props} />;
  }
  return (
    <>
      {SECTION_LISTS[section].map((spec) => (
        <ListSection key={spec.key} title={t(spec.title)} testKey={spec.key}>
          {spec.kind === 'device' ? (
            <DeviceList
              rows={spec.rows(current)}
              selectable
              showAdminEdit={isSuperuser}
              selectionKey={`${spec.key}-${selectionEpoch}`}
              testKey={spec.key}
              onSelectionChange={selectionHandler(spec.key, 'device')}
            />
          ) : (
            <LocationList
              rows={spec.rows(current)}
              selectable
              showAdminEdit={isSuperuser}
              onTogglePurgeable={spec.purge ? togglePurgeable : undefined}
              purgeBusy={spec.purge ? purgeBusy : undefined}
              selectionKey={`${spec.key}-${selectionEpoch}`}
              testKey={spec.key}
              onSelectionChange={selectionHandler(spec.key, 'location')}
            />
          )}
        </ListSection>
      ))}
    </>
  );
};
