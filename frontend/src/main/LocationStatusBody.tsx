import { lazy, Suspense, useMemo } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import LocationStatusRoof from './LocationStatusRoof';
import { changeLines } from './settingChanges';
import { anlageStatusOf } from './locationStatusData';
import type { LocationDetail } from './locationTypes';
import { productStatusProfile } from './projectType';
import { StatusKpiSection } from './StatusKpis';
import { useStatusAccess } from './useStatusAccess';
import TimeRangeSelect from './TimeRangeSelect';
import { LATEST_RANGE, type StatusRange, type TimeRange } from './timeRanges';
import type { useStatusHistory, useStatusRange } from './useStatusHistory';
import {
  useAlarmSpans,
  useSensorLabels,
  useZeitreiheSensors,
} from './useStatusSensors';
import type { useStatusSuspicions } from './useStatusSuspicions';
import {
  type StatusViewMode,
  useShowMoment,
  type useStatusViewSettings,
} from './useStatusViewSettings';
import useSettingChanges from './useSettingChanges';
import ZeitreihePanel from './ZeitreihePanel';
import './LocationStatusView.css';

// The battery chart is Plotly (~1.5 MB): loaded only when staff open the Zeitreihe.
const LocationBatteryVoltagePanel = lazy(() => import('./LocationBatteryVoltagePanel'));

/** The view (roof / Zeitreihe) and the range of both. */
const StatusSwitches = ({
  view,
  onViewChange,
  withZeitreihe,
  range,
  rangeOptions,
  onRangeChange,
}: {
  view: StatusViewMode;
  onViewChange: (view: StatusViewMode) => void;
  /** module_status_timeseries_enabled - without it no view to switch to. */
  withZeitreihe: boolean;
  range: StatusRange;
  rangeOptions: TimeRange[];
  onRangeChange: (range: StatusRange) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="status-switches" data-testid="status-switches">
      {withZeitreihe && (
        <SegmentedControl
          testId="status-view-switch"
          options={[
            { value: 'roof', label: t('status_view_roof') },
            { value: 'zeitreihe', label: t('status_view_zeitreihe') },
          ]}
          value={view}
          onChange={(value) => onViewChange(value as StatusViewMode)}
        />
      )}
      <TimeRangeSelect<StatusRange>
        testId="status-range"
        ranges={[LATEST_RANGE, ...rangeOptions]}
        value={range}
        onChange={onRangeChange}
      />
    </div>
  );
};

/** The Zeitreihe (with a line at every change of the threshold or a pull
 * resistance) - staff: with the battery chart (device maintenance). */
const StatusZeitreihe = ({
  requestedIds,
  battery,
  locationId,
  days,
  demo,
  ...panel
}: Omit<Parameters<typeof ZeitreihePanel>[0], 'requestedIds' | 'changeLines'> & {
  requestedIds: string[] | undefined;
  battery: boolean;
  locationId: number;
  days: number;
  demo: boolean;
}) => {
  const { t } = useTranslation();
  const changes = useSettingChanges(locationId, { demo });
  const lines = useMemo(() => changeLines(changes, t), [changes, t]);
  return (
    <>
      <ZeitreihePanel {...panel} requestedIds={requestedIds ?? null} changeLines={lines} />
      {battery && (
        <Suspense fallback={<Spinner size="sm" />}>
          <LocationBatteryVoltagePanel
            locationId={locationId}
            days={days}
            demo={demo}
          />
        </Suspense>
      )}
    </>
  );
};

/**
 * The status page of an object with samples (not smartex io): the KPIs, the
 * view and range switches and the roof view (plan and Verdachtsstellen) or
 * the Zeitreihe (staff: with the battery chart). The data comes from
 * LocationStatusView's hooks.
 */
const LocationStatusBody = ({
  location,
  locationId,
  demo,
  isStaff,
  settings,
  ranges,
  shown,
  suspicions,
  onFrameTimeChange,
  onZeitreiheShown,
}: {
  location: LocationDetail | null;
  locationId: number;
  demo: boolean;
  isStaff: boolean;
  settings: ReturnType<typeof useStatusViewSettings>;
  ranges: ReturnType<typeof useStatusRange>;
  shown: ReturnType<typeof useStatusHistory>;
  suspicions: ReturnType<typeof useStatusSuspicions>;
  onFrameTimeChange: (ms: number | null) => void;
  onZeitreiheShown: (ids: string[]) => void;
}) => {
  const clusters = suspicions.alarmClusters;
  const { canSeeTimeseries } = useStatusAccess(demo);
  // Without the Zeitreihe tab (module_status_timeseries_enabled) the roof
  // view, whatever the URL asks for.
  const statusView = canSeeTimeseries ? settings.statusView : 'roof';
  const threshold = location?.alarm_threshold ?? null;
  const product = productStatusProfile(location?.project_type);
  const sensors = useSensorLabels(shown.history, product.visualization);
  const zeitreiheSensors = useZeitreiheSensors(
    shown.zeitreihe,
    sensors,
    threshold,
  );
  const alarmSpans = useAlarmSpans({
    mode: suspicions.suspicionMode,
    points: suspicions.computed.points,
    clusters: clusters.clusters,
    now: clusters.loadedAt ?? settings.openedAt,
    sensorLabel: sensors.sensorLabel,
  });
  const showMoment = useShowMoment(
    settings,
    ranges.range,
    shown.now,
    ranges.rangeOptions,
  );

  return (
    <>
      <StatusKpiSection
        loading={clusters.loading || shown.loading}
        denied={clusters.denied}
        clusters={clusters.clusters}
        openSuspicions={suspicions.openSuspicions}
        threshold={threshold}
        history={shown.history}
        isLatest={ranges.isLatest}
        rangeDays={ranges.rangeDays}
        anlage={anlageStatusOf(
          ranges.measurementRange,
          ranges.measurementRangeFailed,
          shown.now,
        )}
        now={shown.now}
      />

      <StatusSwitches
        view={statusView}
        onViewChange={settings.setStatusView}
        withZeitreihe={canSeeTimeseries}
        range={ranges.range}
        rangeOptions={ranges.rangeOptions}
        onRangeChange={settings.selectRange}
      />

      {statusView === 'zeitreihe' ? (
        <StatusZeitreihe
          loading={shown.loading}
          sensors={zeitreiheSensors}
          selectedSensorId={settings.selectedSensor}
          requestedIds={settings.requested.sensors}
          onShownChange={onZeitreiheShown}
          battery={isStaff}
          locationId={locationId}
          days={ranges.rangeDays}
          demo={demo}
        />
      ) : (
        <LocationStatusRoof
          settings={settings}
          shown={shown}
          suspicions={suspicions}
          sensors={sensors}
          alarmSpans={alarmSpans}
          product={product}
          threshold={threshold}
          isLatest={ranges.isLatest}
          isStaff={isStaff}
          demo={demo}
          onFrameTimeChange={onFrameTimeChange}
          onShowMoment={showMoment}
        />
      )}
    </>
  );
};

export default LocationStatusBody;
