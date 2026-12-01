import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bullseye } from 'react-bootstrap-icons';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import PillButton from '../../components/ui/kit/PillButton';
import {
  FullscreenButton,
  FullscreenFrame,
  useFullscreen,
} from '../../components/ui/kit/Fullscreen';
import {
  usePlotlyTouchScroll,
  usePlotlyWheelZoom,
  useWheelHint,
  WheelZoomHint,
} from '../../components/ui/wheelZoom';
import {
  ACCENT,
  baseLayout,
  plotConfig,
  SEMANTIC,
  SEQUENTIAL,
  SERIES,
} from '../../styles/chartTheme';
import {
  baselineDelta,
  draftShape,
  fullWindow,
  hasValues,
  markerAnnotations,
  markerShapes,
  onsetCell,
  plotMs,
  plotRange,
  plotTime,
  roleMark,
  showsPoints,
  viewSpan,
  type ChartView,
  type MarkRange,
  type MeasureEventDetail,
  type MeasureEventSensorSeries,
} from './measureEvents';

type Series = MeasureEventDetail['series'];

type Props = {
  series: Series;
  /** The rows of the heat strip: the event's sensors in the shown order, up to the cap unless expanded. */
  sensors: MeasureEventSensorSeries[];
  /** Sensors beyond the cap (0: none) - "+ N more" shows them, and hides them again. */
  moreCount: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onsetAt: string;
  peakAt: string;
  endAt: string | null;
  /** The sensors being rated (outlined rows) and the one of them in the EP/WP pane. */
  selected: number[];
  focus: number | null;
  /** Picked by the reviewer: the EP/WP pane stays on `focus` (else a hovered row shows there). */
  pinned: boolean;
  /** A click on a row: that sensor alone - `toggle` (Ctrl/⌘): added to or taken from the selection. */
  onSelect: (sensor: number, toggle: boolean) => void;
  onUnpin: () => void;
  /** The sensors I rated (a check mark). */
  rated: number[];
  /** Zoomed to the event or the whole window - the sensor grid follows it. */
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  /** "Mark a region": a drag selects a time span (onMark) instead of zooming. */
  marking: boolean;
  onMarkingChange: (marking: boolean) => void;
  /** The span selected so far (dashed outline), and a new one. */
  draft: MarkRange | null;
  onMark: (range: MarkRange) => void;
};

/** Curve numbers of the figure's traces. */
const HEAT_CURVE = 1;
/** Hovering a heat row shows its sensor below after this pause - no flicker while the pointer passes rows. */
const HOVER_DELAY_MS = 80;
const ROW_HEIGHT = 18;
/** The thin climate pane (dew point, temperature) below EP/WP - only with climate data. */
const CLIMATE_HEIGHT = 90;
/** Points on the lines (short visible ranges): this small. */
const POINT_SIZE = 3;

// Ctrl + wheel zooms (usePlotlyWheelZoom stops the plain wheel), so Plotly's scrollZoom is on.
const CONFIG = { ...plotConfig, scrollZoom: true };

type PlotPoint = { curveNumber: number; pointNumber?: number | number[] };
type PlotEvent = Readonly<{
  points: readonly PlotPoint[];
  /** The mouse event of a click (Ctrl/⌘ toggles the selection). */
  event?: Readonly<{ ctrlKey?: boolean; metaKey?: boolean }>;
}>;
type SelectEvent = Readonly<{
  range?: Readonly<Record<string, readonly (string | number)[]>>;
}> | null;
type RelayoutEvent = Readonly<Record<string, unknown>>;

/** The sensor of a heat strip point - its row. */
const heatRowOf = (event: PlotEvent) => {
  const point = event.points.find((entry) => entry.curveNumber === HEAT_CURVE);
  return Array.isArray(point?.pointNumber) ? point.pointNumber[0] : null;
};

/** The x span (epoch ms) of a Plotly relayout - undefined: not about x, null: back to the whole window. */
export const relayoutSpan = (
  event: RelayoutEvent,
): MarkRange | null | undefined => {
  if (event['xaxis.autorange']) {
    return null;
  }
  const pair = Array.isArray(event['xaxis.range'])
    ? (event['xaxis.range'] as (string | number)[])
    : [event['xaxis.range[0]'], event['xaxis.range[1]']];
  const [from, to] = pair.map((value) =>
    typeof value === 'string' || typeof value === 'number'
      ? plotMs(value)
      : Number.NaN,
  );
  return Number.isFinite(from) && Number.isFinite(to) && to > from
    ? { from, to }
    : undefined;
};

/** The span a box selection covers (epoch ms) - null for none. */
export const selectedSpan = (event: SelectEvent): MarkRange | null => {
  const range = event?.range?.x;
  if (!range || range.length < 2) {
    return null;
  }
  const [a, b] = [plotMs(range[0]), plotMs(range[1])];
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) {
    return null;
  }
  return { from: Math.min(a, b), to: Math.max(a, b) };
};

/**
 * The event on one time axis (the export's window: 3 days before the onset
 * to 7 after, opened zoomed to the event - "Whole window" shows it all):
 * the device mean of |WP-EP| on top, a heat strip with a row per sensor
 * (|WP-EP| minus its baseline; founders ● first, then recruits ○, each by
 * their rise, up to SENSOR_DISPLAY_CAP rows before "+ N more"; the tooltip
 * tells the rise, noise and threshold) in the middle, EP and WP of one
 * sensor below - the selected one (a click selects a row for the rating,
 * Ctrl/⌘ + click several; outlined), or a hovered row until the reviewer
 * picked one. With
 * climate data a thin pane at the bottom shows the dew point - outdoors
 * (Open-Meteo, solid; its temperature hidden in the legend until toggled)
 * and the device's own one (dashed) - the day/night cycle; the Open-Meteo
 * attribution below then. The span and markers run over all panes, thin;
 * up to 2 visible days the lines show their points (single-cell spikes).
 * Ctrl + wheel zooms. "Mark a region": a drag selects a time span.
 */
const MeasureEventChart = ({
  series,
  sensors,
  moreCount,
  expanded,
  onExpandedChange,
  onsetAt,
  peakAt,
  endAt,
  selected,
  focus,
  pinned,
  onSelect,
  onUnpin,
  rated,
  view,
  onViewChange,
  marking,
  onMarkingChange,
  draft,
  onMark,
}: Props) => {
  const { t, i18n } = useTranslation();
  const fullscreen = useFullscreen();
  const [graphDiv, setGraphDiv] = useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  // One finger scrolls the page over the chart - while marking it drags the
  // region instead (two fingers still reach Plotly either way).
  usePlotlyTouchScroll(marking ? null : graphDiv);

  const [hovered, setHovered] = useState<number | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  // The row whose timer runs - moving along it doesn't restart the timer.
  const pendingRow = useRef<number | null>(null);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  // A new focus (picked, or the next sensor after a save) shows at once, not a row hovered before.
  const [shownFocus, setShownFocus] = useState(focus);
  if (shownFocus !== focus) {
    setShownFocus(focus);
    setHovered(null);
  }
  // The span of the view, and the one shown now (a zoom on top of it).
  const viewed = useMemo(
    () => viewSpan(view, series.times, onsetAt, peakAt, endAt),
    [view, series.times, onsetAt, peakAt, endAt],
  );
  const [zoom, setZoom] = useState<{
    key: string;
    span: MarkRange | null;
  } | null>(null);
  // Each click on the view toggle starts afresh: Plotly drops a user zoom (uirevision).
  const [viewEpoch, setViewEpoch] = useState(0);
  // Plotly's own selection box is dropped after each selection and when
  // marking ends - the dashed draft shape shows the region (selectionrevision).
  const [selectionEpoch, setSelectionEpoch] = useState(0);
  const [wasMarking, setWasMarking] = useState(marking);
  if (wasMarking !== marking) {
    setWasMarking(marking);
    if (!marking) {
      setSelectionEpoch((epoch) => epoch + 1);
    }
  }
  const zoomKey = `${view}|${onsetAt}|${viewEpoch}`;
  const visible = (zoom?.key === zoomKey ? zoom.span : null) ?? viewed;
  const visibleMs = visible ? visible.to - visible.from : null;
  const points = visibleMs != null && showsPoints(visibleMs);
  const mode = points ? 'lines+markers' : 'lines';

  // Outdoor (Open-Meteo, the main source) and the device's own dew point:
  // the pane only when at least one of them holds values.
  const hasOutdoor = hasValues(series.dew_point);
  const hasDeviceDew = hasValues(series.device_dew_point);
  const hasClimate = hasOutdoor || hasDeviceDew;
  const x = useMemo(() => series.times.map(plotTime), [series.times]);
  // A picked sensor stays in the pane while the pointer crosses other rows.
  const shownOrder = pinned ? focus : (hovered ?? focus);
  const shown =
    series.sensors.find((sensor) => sensor.sensor_order === shownOrder) ??
    null;

  const roles = useMemo(
    () =>
      new Map(series.sensors.map((sensor) => [sensor.sensor_order, sensor.role])),
    [series.sensors],
  );
  // "S 12 ●" (founder) / "S 12 ○" (recruit), a check mark once I rated it.
  const label = useCallback(
    (order: number) =>
      `${t('me_chart_sensor_short', { order })}${roleMark(roles.get(order))}${
        rated.includes(order) ? ' ✓' : ''
      }`,
    [t, roles, rated],
  );
  const hasRoles = series.sensors.some((sensor) => sensor.role != null);

  const meanTrace = useMemo(
    () => ({
      type: 'scatter',
      mode,
      x,
      y: series.mean,
      xaxis: 'x',
      yaxis: 'y',
      name: t('me_chart_mean'),
      line: { width: 2, color: SERIES },
      marker: { size: POINT_SIZE, color: SERIES },
      connectgaps: false,
      hovertemplate: `${t('me_chart_mean')}: <b>%{y:.1f}</b><extra></extra>`,
    }),
    [x, series.mean, t, mode],
  );

  // The heat strip: built once per answer - hovering only swaps the EP/WP traces.
  const heatTrace = useMemo(() => {
    const onset = onsetCell(series.times, onsetAt);
    const number = new Intl.NumberFormat(i18n.language, {
      maximumFractionDigits: 1,
    });
    const text = (value: number | null | undefined) =>
      value == null ? '–' : number.format(value);
    // Why the sensor is in the event: its role, rise, noise and the threshold of the role.
    const evidence = (sensor: MeasureEventSensorSeries) => {
      const role = sensor.role ? `${t(`me_role_${sensor.role}`)} · ` : '';
      const values = {
        rise: text(sensor.rise),
        noise: text(sensor.noise),
        threshold: text(sensor.threshold),
      };
      return `${role}${
        sensor.threshold == null
          ? t('me_sensor_evidence_no_threshold', values)
          : t('me_sensor_evidence', values)
      }`;
    };
    const z = sensors.map((sensor) => baselineDelta(sensor.d, onset));
    const top = Math.max(
      1,
      ...z.flatMap((row) =>
        row.filter((value): value is number => value != null),
      ),
    );
    return {
      type: 'heatmap',
      x,
      y: sensors.map((sensor) => label(sensor.sensor_order)),
      z,
      customdata: sensors.map((sensor) => {
        const why = evidence(sensor);
        return sensor.d.map((d, cell) => [
          text(d),
          text(sensor.ep[cell]),
          text(sensor.wp[cell]),
          why,
        ]);
      }),
      xaxis: 'x',
      yaxis: 'y2',
      colorscale: SEQUENTIAL,
      zmin: 0,
      zmax: top,
      showscale: true,
      showlegend: false,
      colorbar: {
        title: { text: t('me_chart_delta_short'), side: 'right' },
        thickness: 10,
        len: hasClimate ? 0.34 : 0.4,
        y: hasClimate ? 0.62 : 0.56,
      },
      hovertemplate:
        `<b>%{y}</b> · %{x|%d.%m. %H:%M}<br>` +
        `${t('me_chart_delta')}: <b>%{z:.1f}</b><br>` +
        `${t('me_mode_d')}: <b>%{customdata[0]}</b><br>` +
        `EP: <b>%{customdata[1]}</b><br>WP: <b>%{customdata[2]}</b><br>` +
        `%{customdata[3]}<extra></extra>`,
    };
  }, [sensors, series.times, onsetAt, x, label, t, i18n.language, hasClimate]);

  const pairTraces = useMemo(() => {
    if (!shown) {
      return [];
    }
    const name = label(shown.sensor_order);
    return (['ep', 'wp'] as const).map((key) => ({
      type: 'scatter',
      mode,
      x,
      y: shown[key],
      xaxis: 'x',
      yaxis: 'y3',
      name: `${key.toUpperCase()} · ${name}`,
      line: { width: 1.6, color: SEMANTIC[key] },
      marker: { size: POINT_SIZE, color: SEMANTIC[key] },
      connectgaps: false,
      hovertemplate: `${key.toUpperCase()}: <b>%{y:.1f}</b><extra></extra>`,
    }));
  }, [shown, x, label, mode]);

  const climateTraces = useMemo(() => {
    if (!hasClimate) {
      return [];
    }
    const trace = (
      y: (number | null)[],
      name: string,
      color: string,
      visibleTrace: boolean,
      dash = 'solid',
    ) => ({
      type: 'scatter',
      mode,
      x,
      y,
      xaxis: 'x',
      yaxis: 'y4',
      name,
      // Hidden ones wait in the legend for a click.
      visible: visibleTrace ? true : 'legendonly',
      line: { width: 1.4, color, dash },
      marker: { size: POINT_SIZE, color },
      connectgaps: false,
      hovertemplate: `${name}: <b>%{y:.1f} °C</b><extra></extra>`,
    });
    return [
      ...(hasOutdoor
        ? [
            trace(
              series.dew_point,
              t('me_chart_dew_point'),
              SEMANTIC.rain,
              true,
            ),
          ]
        : []),
      ...(hasDeviceDew && series.device_dew_point
        ? [
            trace(
              series.device_dew_point,
              t('me_chart_device_dew_point'),
              SEMANTIC.rain,
              true,
              'dash',
            ),
          ]
        : []),
      ...(hasOutdoor
        ? [trace(series.temperature, t('me_chart_temperature'), ACCENT, false)]
        : []),
    ];
  }, [
    hasClimate,
    hasOutdoor,
    hasDeviceDew,
    x,
    series.dew_point,
    series.device_dew_point,
    series.temperature,
    t,
    mode,
  ]);

  const data = useMemo(
    () => [meanTrace, heatTrace, ...pairTraces, ...climateTraces],
    [meanTrace, heatTrace, pairTraces, climateTraces],
  );

  const height =
    160 + ROW_HEIGHT * sensors.length + 200 + (hasClimate ? CLIMATE_HEIGHT : 0);
  const paneTitle = shown
    ? `${t('me_chart_pane', { sensor: label(shown.sensor_order) })}${
        pinned && focus === shown.sensor_order ? ` · ${t('me_chart_pinned')}` : ''
      }`
    : '';
  // The selected rows outlined (a heat row's centre is its index on y2).
  const selectedRows = useMemo(
    () =>
      sensors
        .map((sensor, row) => (selected.includes(sensor.sensor_order) ? row : -1))
        .filter((row) => row >= 0),
    [sensors, selected],
  );

  const layout = useMemo(
    () => ({
      ...baseLayout(fullscreen.active ? undefined : height, {
        // Room above the top pane for the peak's triangle.
        margin: { l: 8, r: 12, t: 16, b: 8 },
        showlegend: true,
        legend: { orientation: 'h', x: 0, y: -0.08, font: { size: 11 } },
        // The nearest point only: a unified box would lie over the event.
        hovermode: 'closest',
        // A drag marks a region while marking, else it zooms.
        dragmode: marking ? 'select' : 'zoom',
        selectdirection: 'h',
        // The view's zoom survives the swap of the EP/WP sensor; a click on the
        // view toggle sets its range anew.
        uirevision: `measure-event-${view}-${viewEpoch}`,
        selectionrevision: `measure-event-selection-${selectionEpoch}`,
        selections: [],
        xaxis: {
          type: 'date',
          anchor: hasClimate ? 'y4' : 'y3',
          tickformat: '%d.%m.<br>%H:%M',
          ...(viewed ? { range: plotRange(viewed), autorange: false } : {}),
        },
        yaxis: {
          domain: hasClimate ? [0.83, 1] : [0.8, 1],
          title: { text: t('me_chart_mean_axis') },
        },
        yaxis2: {
          domain: hasClimate ? [0.45, 0.79] : [0.36, 0.76],
          autorange: 'reversed',
          showgrid: false,
          tickfont: { size: 10 },
        },
        yaxis3: {
          domain: hasClimate ? [0.17, 0.41] : [0, 0.3],
          title: { text: paneTitle },
        },
        ...(hasClimate && {
          yaxis4: {
            domain: [0, 0.12],
            title: { text: t('me_chart_climate_axis') },
            tickfont: { size: 10 },
          },
        }),
      }),
      autosize: true,
      shapes: [
        ...markerShapes(series.times, onsetAt, endAt, 'x', 'paper', visibleMs),
        ...selectedRows.map((row) => ({
          type: 'rect',
          xref: 'paper',
          yref: 'y2',
          x0: 0,
          x1: 1,
          y0: row - 0.5,
          y1: row + 0.5,
          fillcolor: SEMANTIC.noFill,
          // (above the heat strip: the shapes' default layer)
          line: { color: SEMANTIC.selection, width: 2 },
        })),
        ...(draft ? [draftShape(draft)] : []),
      ],
      annotations: markerAnnotations(peakAt),
    }),
    [
      fullscreen.active,
      height,
      hasClimate,
      t,
      paneTitle,
      series.times,
      onsetAt,
      peakAt,
      endAt,
      selectedRows,
      marking,
      view,
      viewEpoch,
      selectionEpoch,
      viewed,
      visibleMs,
      draft,
    ],
  );

  const cancelHover = () => {
    window.clearTimeout(hoverTimer.current);
    pendingRow.current = null;
  };

  const onHover = (event: PlotEvent) => {
    const row = heatRowOf(event);
    if (row == null || !sensors[row]) {
      // The mean or EP/WP pane: a row only passed on the way there doesn't switch.
      cancelHover();
      return;
    }
    const order = sensors[row].sensor_order;
    if (order === pendingRow.current) {
      return;
    }
    cancelHover();
    pendingRow.current = order;
    hoverTimer.current = window.setTimeout(() => {
      pendingRow.current = null;
      setHovered(order);
    }, HOVER_DELAY_MS);
  };

  const leave = () => {
    cancelHover();
    setHovered(null);
  };

  const onClick = (event: PlotEvent) => {
    const row = heatRowOf(event);
    if (row == null || !sensors[row]) {
      return;
    }
    onSelect(
      sensors[row].sensor_order,
      Boolean(event.event?.ctrlKey || event.event?.metaKey),
    );
  };

  // Zoomed by Ctrl + wheel or a drag: the points and the span's least width follow.
  const onRelayout = (event: RelayoutEvent) => {
    const span = relayoutSpan(event);
    if (span === undefined) {
      return;
    }
    setZoom({ key: zoomKey, span: span ?? fullWindow(series.times) });
  };

  const onSelected = (event: SelectEvent) => {
    const span = selectedSpan(event);
    if (marking && span) {
      onMark(span);
    }
    if (span) {
      setSelectionEpoch((epoch) => epoch + 1);
    }
  };

  const changeView = (next: ChartView) => {
    setZoom(null);
    setViewEpoch((epoch) => epoch + 1);
    onViewChange(next);
  };

  return (
    <FullscreenFrame state={fullscreen}>
      <div className="me-chart" data-testid="measure-events-chart">
        <div className="me-chart-head">
          <div className="me-chart-title">
            <b>{t('me_chart_title')}</b>
            <div className="me-chart-sub">{t('me_chart_sub')}</div>
          </div>
          <div className="me-chart-tools">
            <span className="me-view-toggle">
              <PillButton
                label={t('me_view_event')}
                variant="ghost"
                active={view === 'event'}
                onClick={() => changeView('event')}
                testId="measure-events-view-event"
              />
              <PillButton
                label={t('me_view_full')}
                variant="ghost"
                active={view === 'full'}
                onClick={() => changeView('full')}
                testId="measure-events-view-full"
              />
            </span>
            <PillButton
              label={t('me_mark_region')}
              icon={<Bullseye size={12} />}
              variant="ghost"
              active={marking}
              title={t('me_mark_region_title')}
              onClick={() => onMarkingChange(!marking)}
              testId="measure-events-mark"
            />
            <FullscreenButton
              state={fullscreen}
              testId="measure-events-chart-fullscreen"
            />
          </div>
        </div>
        {marking && !draft && (
          <div className="me-mark-hint" data-testid="measure-events-mark-hint">
            {t('me_mark_hint')}
          </div>
        )}
        {pinned && focus != null && (
          <div className="me-pinned" data-testid="measure-events-pinned">
            {t('me_chart_pinned_hint', { sensor: label(focus) })}
            <PillButton
              label={t('me_chart_unpin')}
              variant="ghost"
              onClick={onUnpin}
              testId="measure-events-unpin"
            />
          </div>
        )}
        <div
          className={`me-chart-body${marking ? ' me-chart-body--marking' : ''}`}
          onMouseLeave={leave}
        >
          <WheelZoomHint
            visible={wheelHint}
            radius={0}
            testId="measure-events-wheel-hint"
          />
          <Plot
            data={data as never}
            layout={layout as never}
            config={CONFIG}
            onInitialized={(_, div) => setGraphDiv(div as HTMLElement)}
            onHover={onHover as never}
            onClick={onClick as never}
            onRelayout={onRelayout as never}
            onSelected={onSelected as never}
            useResizeHandler
            className="me-chart-plot"
            style={{
              width: '100%',
              height: fullscreen.active ? '85vh' : `${height}px`,
            }}
          />
        </div>
        <div className="me-chart-foot">
          {moreCount > 0 && (
            <PillButton
              label={
                expanded
                  ? t('me_sensors_less')
                  : t('me_sensors_more', { count: moreCount })
              }
              variant="ghost"
              onClick={() => onExpandedChange(!expanded)}
              testId="measure-events-sensors-more"
            />
          )}
          {hasRoles && (
            <span
              className="me-roles-legend"
              data-testid="measure-events-roles-legend"
            >
              {t('me_roles_legend')}
            </span>
          )}
        </div>
        {hasOutdoor && (
          // Open-Meteo's licence (CC BY 4.0) asks for the attribution.
          <div
            className="me-chart-attribution"
            data-testid="measure-events-weather-attribution"
          >
            {t('me_chart_weather_data')}{' '}
            <a
              href="https://open-meteo.com/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open-Meteo
            </a>{' '}
            (CC BY 4.0)
          </div>
        )}
      </div>
    </FullscreenFrame>
  );
};

export default MeasureEventChart;
