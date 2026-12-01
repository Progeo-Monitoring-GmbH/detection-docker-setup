import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import DeviceRenameModal from '../components/modal/DeviceRenameModal';
import type { ClimateResponse } from '../components/device/ClimateChart';
import {
  availableTimeRanges,
  bucketLabel,
  effectiveTimeRange,
  TIME_RANGE_DAYS,
  timeRangeCandidates,
  type TimeRange,
} from './timeRanges';
import useMeasurementRange from './useMeasurementRange';
import type { DeviceKind } from './locationTypes';
import { staffFlags } from './access';
import { useRequest } from '../hooks/useRequest';
import useClimateMeasurementTools from './useClimateMeasurementTools';
import { ClimatePanel, ClimateToolbar, ClimateToolDialogs } from './LocationClimateParts';
import './LocationClimatePanels.css';

type LocationClimatePanelsProps = {
  locationId: number;
  /** Public demo view: read the series from /v1/demo/. */
  demo?: boolean;
  /** The battery chart - LocationStatusView shows it to staff only. */
  showBattery?: boolean;
  /** The device highlighted in every chart - pass both to share it (e.g.
   * with the climate heatmap); without, the panels keep their own. */
  hoveredDeviceId?: number | null;
  onHoverDevice?: (deviceId: number | null) => void;
  /** The range, picked by the parent (Analyse tab: one toggle for the
   * heatmap and the charts) - without, the panels offer their own toggle. */
  range?: TimeRange;
  /** The page's frame slider (epoch ms): a line on every chart. */
  frameTime?: number | null;
  /** Reports the times (Unix seconds, oldest first) of all readings - the
   * page's slider runs over them when there is no heatmap. */
  onFramesChange?: (timestamps: number[]) => void;
  /** data-testid of the panels (default "climate-panels"); their parts derive from it. */
  testId?: string;
  /** New climate data (a live update in a tab of a mixed location): reload
   * quietly in the picked range - the charts stay until it is there. */
  revision?: number;
  /** Called whenever an answer arrived (also a refusal or an error) - the
   * other tab of the page loads then (DeviceKindTabs). */
  onReady?: () => void;
  /** The device kind of these panels in a location with leak devices too:
   * the offered ranges follow the climate sensors only. */
  kind?: DeviceKind;
};

/**
 * The device highlighted in every chart: the parent's when it passes
 * `onHoverDevice`, else the panels' own.
 */
const useHoveredDevice = (
  controlled: number | null | undefined,
  onHoverDevice: ((deviceId: number | null) => void) | undefined,
) => {
  const [own, setOwn] = useState<number | null>(null);
  return onHoverDevice
    ? { hoveredDeviceId: controlled ?? null, setHoveredDeviceId: onHoverDevice }
    : { hoveredDeviceId: own, setHoveredDeviceId: setOwn };
};

/**
 * Reference time of the comparison tooltips (a clicked point) - shared by
 * every chart, so humidity and temperature compare against the same moment.
 * Kept per range - another range (also the parent's) drops it.
 */
const useReferenceTime = (range: TimeRange) => {
  const [reference, setReference] = useState<{ range: TimeRange; time: number } | null>(null);
  const referenceTime = reference?.range === range ? reference.time : null;
  const setReferenceTime = useCallback(
    (time: number | null) => setReference(time == null ? null : { range, time }),
    [range],
  );
  return { referenceTime, setReferenceTime };
};

/** The times (Unix seconds, oldest first) of all readings of the devices. */
const useClimateFrames = (
  climate: ClimateResponse | null | undefined,
  onFramesChange: ((timestamps: number[]) => void) | undefined,
) => {
  const frames = useMemo(
    () => [...new Set((climate?.devices ?? []).flatMap((device) => device.timestamps))].sort((a, b) => a - b),
    [climate],
  );
  useEffect(() => {
    onFramesChange?.(frames);
  }, [frames, onFramesChange]);
};

/**
 * The climate data of the range - the own toggle's (only ranges the data
 * reaches into; an unavailable selection falls back to the longest offered
 * range) unless the parent picks it.
 */
const useClimateData = ({
  locationId,
  demo,
  isStaff,
  controlledRange,
  kind,
  revision,
  onReady,
}: {
  locationId: number;
  demo: boolean;
  isStaff: boolean;
  controlledRange: TimeRange | undefined;
  kind: DeviceKind | undefined;
  revision: number | undefined;
  onReady: (() => void) | undefined;
}) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const measurementRange = useMeasurementRange(locationId, demo, controlledRange == null, kind);
  const availableRanges = useMemo(
    () => availableTimeRanges(measurementRange, timeRangeCandidates({ long: true, staff: isStaff })),
    [isStaff, measurementRange],
  );
  const [selectedRange, setSelectedRange] = useState<TimeRange>('7d');
  const range = controlledRange ?? effectiveTimeRange(selectedRange, availableRanges);
  // Only the answer for the current object and range lands (useRequest) - a
  // slow (long-range, aggregated) one must not overwrite the range picked after it.
  const {
    data: climate,
    loading,
    error: climateError,
    reload: reloadClimate,
  } = useRequest<ClimateResponse | null>(
    `${demo ? '/v1/demo' : '/v1/location'}/${locationId}/climate/?days=${TIME_RANGE_DAYS[range]}`,
    {
      auth,
      revision,
      transform: (body) => (body || null) as ClimateResponse | null,
      onError: (error) => {
        if (error?.response?.status !== 403) {
          showRequestError(enqueueSnackbar, 'Could not load climate data', error);
        }
      },
    },
  );
  useEffect(() => {
    if (!loading) {
      onReady?.();
    }
  }, [loading, onReady]);
  return {
    availableRanges,
    setSelectedRange,
    range,
    climate,
    loading,
    denied: climateError?.response?.status === 403,
    // A reload after a change (clean, import, rename).
    loadClimate: () => void reloadClimate(),
  };
};

/**
 * smartex io objects (ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_IO): no samples,
 * so no heatmap - instead humidity, temperature and battery per device, from
 * GET /v1/location/<pk>/climate/.
 */
const LocationClimatePanels = ({
  locationId,
  demo = false,
  showBattery = true,
  hoveredDeviceId: controlledHoveredDevice,
  onHoverDevice,
  range: controlledRange,
  frameTime = null,
  onFramesChange,
  testId = 'climate-panels',
  revision,
  onReady,
  kind,
}: LocationClimatePanelsProps) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const flags = staffFlags(auth?.user);
  const isStaff = !demo && flags.isStaffOrSuperuser;
  const data = useClimateData({ locationId, demo, isStaff, controlledRange, kind, revision, onReady });
  const { range, climate } = data;
  const { hoveredDeviceId, setHoveredDeviceId } = useHoveredDevice(controlledHoveredDevice, onHoverDevice);
  const { referenceTime, setReferenceTime } = useReferenceTime(range);
  const [renameOpen, setRenameOpen] = useState(false);
  useClimateFrames(climate, onFramesChange);
  // Long ranges come back averaged per bucket (null/absent for raw data).
  const bucketSeconds = climate?.bucket_seconds ?? null;
  const bucket = bucketLabel(bucketSeconds);

  const isSuperuser = !demo && flags.isSuperuser;
  const tools = useClimateMeasurementTools(locationId, data.loadClimate);

  const panel = {
    testId,
    denied: data.denied,
    loading: data.loading && !climate,
    chart: {
      devices: climate?.devices ?? [],
      hoveredDeviceId,
      onHoverDevice: setHoveredDeviceId,
      bucketSeconds,
      referenceTime,
      onReferenceChange: setReferenceTime,
      frameTime,
      rainEvents: climate?.rain_events,
    },
  };

  return (
    <div className="climate-panels" data-testid={testId}>
      {(controlledRange == null || bucket || isSuperuser) && (
        <ClimateToolbar
          testId={testId}
          ranges={controlledRange == null ? data.availableRanges : null}
          range={range}
          onRange={data.setSelectedRange}
          bucket={bucket}
          isSuperuser={isSuperuser}
          tools={tools}
          // Export, import and "delete all" act on every measurement of the
          // location - in the Klima tab of a leak object (`kind` set) that is the
          // leak history too: only in a pure climate object.
          offerMeasurementTools={isSuperuser && kind == null}
          onRename={() => setRenameOpen(true)}
        />
      )}
      <ClimatePanel
        {...panel}
        metric="humidity"
        title={t('climate_humidity_title')}
        axisTitle={t('climate_humidity_axis')}
        unit="%"
      />
      <ClimatePanel
        {...panel}
        metric="temperature"
        title={t('climate_temperature_title')}
        axisTitle={t('climate_temperature_axis')}
        unit="°C"
      />
      {showBattery && (
        <ClimatePanel
          {...panel}
          metric="battery"
          title={t('climate_battery_title')}
          axisTitle={t('climate_battery_axis')}
          unit="%"
        />
      )}
      {isSuperuser && (
        <DeviceRenameModal
          show={renameOpen}
          locationId={locationId}
          onClose={() => setRenameOpen(false)}
          onSaved={data.loadClimate}
        />
      )}
      <ClimateToolDialogs testId={testId} tools={tools} />
    </div>
  );
};

export default LocationClimatePanels;
