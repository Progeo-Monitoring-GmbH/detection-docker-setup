import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import BadgePicker from '../../components/ui/kit/BadgePicker';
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
  AXIS,
  baseLayout,
  plotConfig,
  SEMANTIC,
  SEQUENTIAL,
  SERIES,
} from '../../styles/chartTheme';
import {
  baselineDelta,
  hasValues,
  markerShapes,
  MAX_EXTRA_SENSORS,
  onsetCell,
  plotTime,
  strongestSensor,
  type MeasureEventDetail,
} from './measureEvents';

type Series = MeasureEventDetail['series'];

type Props = {
  series: Series;
  onsetAt: string;
  peakAt: string;
  endAt: string | null;
  /** The sensor the reviewer pinned to the EP/WP pane (null: the hovered or strongest one). */
  pinned: number | null;
  onPin: (sensor: number | null) => void;
  /** Sensors of the device added to the chart, and the picker's change. */
  extraSensors: number[];
  onExtraSensorsChange: (sensors: number[]) => void;
  /** Added sensors are loading. */
  loading: boolean;
};

/** Curve numbers of the figure's traces. */
const HEAT_CURVE = 1;
/** Hovering a heat row shows its sensor below after this pause - no flicker while the pointer passes rows. */
const HOVER_DELAY_MS = 80;
const ROW_HEIGHT = 18;
/** The thin climate pane (dew point, temperature) below EP/WP - only with climate data. */
const CLIMATE_HEIGHT = 90;

// Ctrl + wheel zooms (usePlotlyWheelZoom stops the plain wheel), so Plotly's scrollZoom is on.
const CONFIG = { ...plotConfig, scrollZoom: true };

type PlotPoint = { curveNumber: number; pointNumber?: number | number[] };
type PlotEvent = Readonly<{ points: readonly PlotPoint[] }>;

/** The sensor of a heat strip point - its row. */
const heatRowOf = (event: PlotEvent) => {
  const point = event.points.find((entry) => entry.curveNumber === HEAT_CURVE);
  return Array.isArray(point?.pointNumber) ? point.pointNumber[0] : null;
};

/**
 * The event on one time axis (the export's window: 3 days before the onset
 * to 7 after): the device mean of |WP-EP| on top, a heat strip with a row
 * per sensor (|WP-EP| minus its baseline) in the middle, EP and WP of one
 * sensor below - the strongest, the hovered row or the pinned one (click a
 * row). With climate data a thin pane at the bottom shows the dew point -
 * outdoors (Open-Meteo, solid; its temperature hidden in the legend until
 * toggled) and the device's own one (dashed) - the day/night cycle; the
 * Open-Meteo attribution below then. The span and markers run over all
 * panes. Ctrl + wheel zooms.
 */
const MeasureEventChart = ({
  series,
  onsetAt,
  peakAt,
  endAt,
  pinned,
  onPin,
  extraSensors,
  onExtraSensorsChange,
  loading,
}: Props) => {
  const { t, i18n } = useTranslation();
  const fullscreen = useFullscreen();
  const [graphDiv, setGraphDiv] = useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(graphDiv);

  const [hovered, setHovered] = useState<number | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  // The row whose timer runs - moving along it doesn't restart the timer.
  const pendingRow = useRef<number | null>(null);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  const { sensors } = series;
  // Outdoor (Open-Meteo, the main source) and the device's own dew point:
  // the pane only when at least one of them holds values.
  const hasOutdoor = hasValues(series.dew_point);
  const hasDeviceDew = hasValues(series.device_dew_point);
  const hasClimate = hasOutdoor || hasDeviceDew;
  const x = useMemo(() => series.times.map(plotTime), [series.times]);
  const strongest = useMemo(() => strongestSensor(sensors), [sensors]);
  // A pinned sensor stays in the pane while the pointer crosses other rows.
  const shownOrder = pinned ?? hovered ?? strongest?.sensor_order ?? null;
  const shown =
    sensors.find((sensor) => sensor.sensor_order === shownOrder) ?? strongest;

  const label = useCallback(
    (order: number, inEvent: boolean) =>
      inEvent
        ? t('me_chart_sensor_short', { order })
        : t('me_chart_sensor_extra', { order }),
    [t],
  );

  const meanTrace = useMemo(
    () => ({
      type: 'scatter',
      mode: 'lines',
      x,
      y: series.mean,
      xaxis: 'x',
      yaxis: 'y',
      name: t('me_chart_mean'),
      line: { width: 2, color: SERIES },
      connectgaps: false,
      hovertemplate: `${t('me_chart_mean')}: <b>%{y:.1f}</b><extra></extra>`,
    }),
    [x, series.mean, t],
  );

  // The heat strip: built once per answer - hovering only swaps the EP/WP traces.
  const heatTrace = useMemo(() => {
    const onset = onsetCell(series.times, onsetAt);
    const number = new Intl.NumberFormat(i18n.language, {
      maximumFractionDigits: 1,
    });
    const text = (value: number | null) =>
      value == null ? '–' : number.format(value);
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
      y: sensors.map((sensor) => label(sensor.sensor_order, sensor.in_event)),
      z,
      customdata: sensors.map((sensor) =>
        sensor.d.map((d, cell) => [
          text(d),
          text(sensor.ep[cell]),
          text(sensor.wp[cell]),
        ]),
      ),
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
        `EP: <b>%{customdata[1]}</b><br>WP: <b>%{customdata[2]}</b><extra></extra>`,
    };
  }, [sensors, series.times, onsetAt, x, label, t, i18n.language, hasClimate]);

  const pairTraces = useMemo(() => {
    if (!shown) {
      return [];
    }
    const name = label(shown.sensor_order, shown.in_event);
    return (['ep', 'wp'] as const).map((key) => ({
      type: 'scatter',
      mode: 'lines',
      x,
      y: shown[key],
      xaxis: 'x',
      yaxis: 'y3',
      name: `${key.toUpperCase()} · ${name}`,
      line: { width: 1.6, color: SEMANTIC[key] },
      connectgaps: false,
      hovertemplate: `${key.toUpperCase()}: <b>%{y:.1f}</b><extra></extra>`,
    }));
  }, [shown, x, label]);

  const climateTraces = useMemo(() => {
    if (!hasClimate) {
      return [];
    }
    const trace = (
      y: (number | null)[],
      name: string,
      color: string,
      visible: boolean,
      dash = 'solid',
    ) => ({
      type: 'scatter',
      mode: 'lines',
      x,
      y,
      xaxis: 'x',
      yaxis: 'y4',
      name,
      // Hidden ones wait in the legend for a click.
      visible: visible ? true : 'legendonly',
      line: { width: 1.4, color, dash },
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
  ]);

  const data = useMemo(
    () => [meanTrace, heatTrace, ...pairTraces, ...climateTraces],
    [meanTrace, heatTrace, pairTraces, climateTraces],
  );

  const eventRows = sensors.filter((sensor) => sensor.in_event).length;
  const height =
    160 + ROW_HEIGHT * sensors.length + 200 + (hasClimate ? CLIMATE_HEIGHT : 0);
  const paneTitle = shown
    ? `${t('me_chart_pane', { sensor: label(shown.sensor_order, shown.in_event) })}${
        pinned === shown.sensor_order ? ` · ${t('me_chart_pinned')}` : ''
      }`
    : '';

  const layout = useMemo(
    () => ({
      ...baseLayout(fullscreen.active ? undefined : height, {
        margin: { l: 8, r: 12, t: 8, b: 8 },
        showlegend: true,
        legend: { orientation: 'h', x: 0, y: -0.08, font: { size: 11 } },
        hovermode: 'x unified',
        // Zoom survives the swap of the EP/WP sensor.
        uirevision: 'measure-event',
        xaxis: {
          type: 'date',
          anchor: hasClimate ? 'y4' : 'y3',
          tickformat: '%d.%m.<br>%H:%M',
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
        ...markerShapes(series.times, onsetAt, peakAt, endAt),
        // The added sensors below a line under the event's ones.
        ...(eventRows > 0 && eventRows < sensors.length
          ? [
              {
                type: 'line',
                xref: 'paper',
                yref: 'y2',
                x0: 0,
                x1: 1,
                y0: eventRows - 0.5,
                y1: eventRows - 0.5,
                line: { color: AXIS, width: 2 },
              },
            ]
          : []),
      ],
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
      eventRows,
      sensors.length,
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
    const order = sensors[row].sensor_order;
    onPin(order === pinned ? null : order);
  };

  const eventSensors = new Set(
    sensors
      .filter((sensor) => sensor.in_event)
      .map((sensor) => sensor.sensor_order),
  );
  const addable = series.available_sensors.filter(
    (order) => !eventSensors.has(order),
  );
  const toSensors = (text: string) =>
    text
      .split(/[,;\s]+/)
      .map(Number)
      .filter((order) => addable.includes(order));
  const changeExtras = (next: number[]) =>
    onExtraSensorsChange(next.slice(0, MAX_EXTRA_SENSORS));

  return (
    <FullscreenFrame state={fullscreen}>
      <div className="me-chart" data-testid="measure-events-chart">
        <div className="me-chart-head">
          <div className="me-chart-title">
            <b>{t('me_chart_title')}</b>
            <div className="me-chart-sub">{t('me_chart_sub')}</div>
          </div>
          <div className="me-chart-tools">
            <div className="me-extra-sensors">
              <span className="me-extra-label">{t('me_extra_sensors')}</span>
              <BadgePicker<number>
                selected={extraSensors}
                onChange={changeExtras}
                keyOf={(order) => order}
                badgeLabel={(order) => <b>{order}</b>}
                optionLabel={(order) => t('me_chart_sensor', { order })}
                search={(text) =>
                  addable.filter(
                    (order) =>
                      String(order).includes(text) &&
                      !extraSensors.includes(order),
                  )
                }
                fromText={toSensors}
                placeholder={t('me_extra_search')}
                emptyLabel={t('me_extra_none')}
                delay={0}
                testId="measure-events-extra-sensors"
              />
              {loading && (
                <Spinner
                  size="sm"
                  animation="border"
                  data-testid="measure-events-extra-loading"
                />
              )}
            </div>
            <FullscreenButton
              state={fullscreen}
              testId="measure-events-chart-fullscreen"
            />
          </div>
        </div>
        {pinned != null && (
          <div className="me-pinned" data-testid="measure-events-pinned">
            {t('me_chart_pinned_hint', {
              sensor: label(pinned, eventSensors.has(pinned)),
            })}
            <PillButton
              label={t('me_chart_unpin')}
              variant="ghost"
              onClick={() => onPin(null)}
              testId="measure-events-unpin"
            />
          </div>
        )}
        <div className="me-chart-body" onMouseLeave={leave}>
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
            useResizeHandler
            className="me-chart-plot"
            style={{
              width: '100%',
              height: fullscreen.active ? '85vh' : `${height}px`,
            }}
          />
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
