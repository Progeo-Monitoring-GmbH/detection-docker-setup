import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { AlarmSpan } from '../components/device/FrameSlider';
import { formatRatio } from '../components/device/readingUnit';
import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import {
  sensorList,
  suspicionSpansOf,
  type ComputedSuspicionPoint,
  type SuspicionMode,
} from './computedSuspicion';
import {
  alarmSpansOf,
  measurePointMeters,
  sensorNameOf,
  type VerdachtsstelleCluster,
} from './locationStatusData';
import type { PlanVisualization } from './projectType';
import { zeitreiheSensorsOf } from './zeitreiheSensors';

/**
 * The sensors as the status page names them: the placed ProgeoMeasurePoint
 * of a sensor, if any (its name and own threshold override win over the
 * generic label/object default), its label, metres and whether it is off.
 */
export const useSensorLabels = (
  history: SensorHeatmapResponse | null,
  visualization: PlanVisualization,
) => {
  const { t } = useTranslation();
  const sensorPoints = useMemo(() => history?.sensor_points ?? [], [history]);
  const measurePointOf = useCallback(
    (sensorId: number) => sensorPoints.find((point) => point.pos === sensorId),
    [sensorPoints],
  );
  // The name the plan gives a sensor (its own, else its dm band / line);
  // "Sensor #7" only without one.
  const sensorLabel = useCallback(
    (sensorId: number) =>
      sensorNameOf(
        measurePointOf(sensorId),
        visualization === 'lines'
          ? (row) => t('status_line_label', { line: row + 1 })
          : null,
      ) ?? t('status_sensor_label', { sensor: sensorId }),
    [measurePointOf, t, visualization],
  );
  const metersOf = useCallback(
    (sensorId: number) => measurePointMeters(measurePointOf(sensorId)),
    [measurePointOf],
  );
  const disabledOf = useCallback(
    (sensorId: number) => Boolean(measurePointOf(sensorId)?.disabled),
    [measurePointOf],
  );
  return { measurePointOf, sensorLabel, metersOf, disabledOf };
};

/**
 * Zeitreihe ("Letzte 24 h" ... "Letzte 3 Jahre", see timeRanges.ts): the
 * measured value of every sensor over the range, cut out of the loaded
 * history like the heatmap's frames - classified for ZeitreihePanel.
 */
export const useZeitreiheSensors = (
  zeitreihe: Parameters<typeof zeitreiheSensorsOf>[0],
  {
    measurePointOf,
    sensorLabel,
    disabledOf,
  }: ReturnType<typeof useSensorLabels>,
  threshold: number | null,
) =>
  useMemo(
    () =>
      zeitreiheSensorsOf(
        zeitreihe,
        sensorLabel,
        (sensorId) => measurePointOf(sensorId)?.threshold ?? threshold,
        disabledOf,
      ),
    [measurePointOf, sensorLabel, disabledOf, threshold, zeitreihe],
  );

/**
 * The Verdachtsstellen's periods on the plan's frame slider - one lane each,
 * as the panel lists them: the computed points ("Verdachtsstelle A", with
 * their sensors and peak), or - staff's per-sensor mode - one per sensor.
 */
export const useAlarmSpans = ({
  mode,
  points,
  clusters,
  now,
  sensorLabel,
}: {
  mode: SuspicionMode;
  points: ComputedSuspicionPoint[];
  clusters: VerdachtsstelleCluster[];
  now: number;
  sensorLabel: (sensorId: number) => string;
}) => {
  const { t } = useTranslation();
  return useMemo((): AlarmSpan[] => {
    const peak = (ratio: number | null | undefined) =>
      ratio != null
        ? [
            {
              label: t('frame_slider_lane_peak'),
              value: `${formatRatio(ratio)} ${t('heatmap_ratio_readout')}`,
            },
          ]
        : [];
    if (mode === 'computed') {
      return suspicionSpansOf(
        points,
        now,
        (letter) => t('status_suspicion_span', { letter }),
        (point) => [
          {
            label: t('frame_slider_lane_sensors'),
            value: sensorList(point.sensor_ids, sensorLabel),
          },
          ...peak(point.max_exceedance),
        ],
      );
    }
    return alarmSpansOf(clusters, now, (cluster) =>
      sensorLabel(cluster.sensor_id),
    ).map((span) => {
      const cluster = clusters.find((item) => item.id === span.key);
      const ratio =
        cluster?.max_value != null && cluster.threshold
          ? cluster.max_value / cluster.threshold
          : null;
      return { ...span, details: peak(ratio) };
    });
  }, [clusters, mode, now, points, sensorLabel, t]);
};
