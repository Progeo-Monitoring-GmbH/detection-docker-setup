import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { SensorRows } from './MeasureEventMoreSensors';
import {
  chartHeight,
  chartLayout,
  climateOf,
  paneTitleText,
  type EventMarks,
} from './measureEventChartFigure';
import {
  useChartData,
  useChartView,
  usePaneSensor,
  useSensorLabel,
  type ChartSelection,
  type RegionMarking,
} from './measureEventChartHooks';
import type { ChartView, MeasureEventDetail } from './measureEvents';

type LayoutArgs = Parameters<typeof chartLayout>[0];

type ChartLayoutArgs = Pick<
  LayoutArgs,
  | 'height'
  | 'hasClimate'
  | 'view'
  | 'paneTitle'
  | 'times'
  | 'marks'
  | 'sensors'
  | 'selected'
  | 't'
> & {
  /** The span shown and the epochs that make Plotly drop a zoom or a selection box. */
  zoom: Pick<
    LayoutArgs,
    'viewEpoch' | 'selectionEpoch' | 'viewed' | 'visibleMs' | 'measured'
  >;
  region: Pick<LayoutArgs, 'marking' | 'draft'>;
};

/** The figure's layout - built again only when one of its inputs changes. */
const useChartLayout = ({
  height,
  hasClimate,
  view,
  zoom: { viewEpoch, selectionEpoch, viewed, visibleMs, measured },
  region: { marking, draft },
  paneTitle,
  times,
  marks: { onsetAt, peakAt, endAt },
  sensors,
  selected,
  t,
}: ChartLayoutArgs) =>
  useMemo(
    () =>
      chartLayout({
        height,
        hasClimate,
        marking,
        view,
        viewEpoch,
        selectionEpoch,
        viewed,
        visibleMs,
        paneTitle,
        times,
        marks: { onsetAt, peakAt, endAt },
        sensors,
        selected,
        draft,
        measured,
        t,
      }),
    [
      height,
      hasClimate,
      marking,
      view,
      viewEpoch,
      selectionEpoch,
      viewed,
      visibleMs,
      paneTitle,
      t,
      times,
      onsetAt,
      peakAt,
      endAt,
      sensors,
      selected,
      draft,
      measured,
    ],
  );

export type EventChartArgs = {
  series: MeasureEventDetail['series'];
  /** The rows of the heat strip and "+ N more". */
  rows: SensorRows;
  marks: EventMarks;
  selection: ChartSelection;
  /** The sensors I rated (a check mark). */
  rated: number[];
  /** Zoomed to the event or the whole window - the sensor grid follows it. */
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  /** "Mark a region": a drag selects a time span instead of zooming. */
  region: RegionMarking;
};

/**
 * MeasureEventChart's figure: the sensor in the EP/WP pane, the span shown,
 * the sensors' labels, the traces and the layout (`fullscreen`: as high as
 * the frame).
 */
export const useEventChart = (
  {
    series,
    rows,
    marks,
    selection,
    rated,
    view,
    onViewChange,
    region,
  }: EventChartArgs,
  fullscreen: boolean,
) => {
  const { t } = useTranslation();
  const pane = usePaneSensor(series.sensors, selection);
  const zoom = useChartView({
    view,
    onViewChange,
    times: series.times,
    marks,
    region,
  });
  const label = useSensorLabel(series.sensors, rated);
  const { sensors } = rows;
  const { hasClimate } = climateOf(series);

  const data = useChartData({
    series,
    sensors,
    onsetAt: marks.onsetAt,
    shown: pane.shown,
    label,
    visibleMs: zoom.visibleMs,
    hasClimate,
  });
  const height = chartHeight(sensors.length, hasClimate);
  const layout = useChartLayout({
    height: fullscreen ? undefined : height,
    hasClimate,
    view,
    zoom,
    region,
    paneTitle: paneTitleText(pane.shown, selection, label, t),
    times: series.times,
    marks,
    sensors,
    selected: selection.sensors,
    t,
  });
  return { pane, zoom, label, data, layout, height };
};

export type EventChart = ReturnType<typeof useEventChart>;
