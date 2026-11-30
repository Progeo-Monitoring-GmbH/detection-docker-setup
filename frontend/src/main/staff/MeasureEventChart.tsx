import { useMemo, useState } from 'react';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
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
import { ACCENT, baseLayout, CATEGORICAL, plotConfig } from './chartTheme';
import { INK } from '../../styles/chartTheme';
import type { MeasureEventDetail } from './measureEvents';

export type ChartMode = 'd' | 'ep' | 'wp';

type Props = {
  series: MeasureEventDetail['series'];
  onsetAt: string;
  peakAt: string;
  endAt: string | null;
  mode: ChartMode;
};

const CHART_HEIGHT = 320;

/** Plotly wants the naive "YYYY-MM-DD HH:MM:SS" of the server's local times; the offset (if any) is dropped. */
const plotTime = (iso: string) => iso.slice(0, 19).replace('T', ' ');

/**
 * One line per sensor of the event (the window of the export: 3 days before
 * the onset to 7 days after) and, for |WP-EP|, the device mean dashed. The
 * onset, peak and end are vertical markers. Ctrl + wheel zooms.
 */
const MeasureEventChart = ({ series, onsetAt, peakAt, endAt, mode }: Props) => {
  const { t } = useTranslation();
  const fullscreen = useFullscreen();
  const [graphDiv, setGraphDiv] = useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(graphDiv);

  const x = useMemo(() => series.times.map(plotTime), [series.times]);

  const data = useMemo(() => {
    const lines = series.sensors.map((sensor, index) => ({
      type: 'scatter' as const,
      mode: 'lines' as const,
      x,
      y: sensor[mode],
      name: t('me_chart_sensor', { order: sensor.sensor_order }),
      line: { width: 1.5, color: CATEGORICAL[index % CATEGORICAL.length] },
      connectgaps: false,
    }));
    // The mean is the one of |WP-EP|, so it only fits that view.
    if (mode === 'd') {
      lines.push({
        type: 'scatter',
        mode: 'lines',
        x,
        y: series.mean,
        name: t('me_chart_mean'),
        line: { width: 2, color: INK, dash: 'dash' } as never,
        connectgaps: false,
      });
    }
    return lines;
  }, [series, x, mode, t]);

  const layout = useMemo(() => {
    const markers = [
      { at: onsetAt, label: t('me_marker_onset'), color: ACCENT },
      { at: peakAt, label: t('me_marker_peak'), color: ACCENT },
      ...(endAt
        ? [{ at: endAt, label: t('me_marker_end'), color: ACCENT }]
        : []),
    ];
    return {
      ...baseLayout(fullscreen.active ? undefined : CHART_HEIGHT, {
        margin: { l: 8, r: 12, t: 24, b: 8 },
        showlegend: true,
        legend: { orientation: 'h', y: -0.2 },
        hovermode: 'x unified',
        uirevision: mode,
        xaxis: { type: 'date' },
        yaxis: {
          title: { text: mode === 'd' ? t('me_mode_d') : mode.toUpperCase() },
        },
      }),
      autosize: true,
      shapes: markers.map(({ at, color }) => ({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: plotTime(at),
        x1: plotTime(at),
        y0: 0,
        y1: 1,
        line: { color, width: 1.5, dash: 'dot' },
      })),
      annotations: markers.map(({ at, label, color }) => ({
        x: plotTime(at),
        xref: 'x',
        y: 1,
        yref: 'paper',
        yanchor: 'bottom',
        text: label,
        showarrow: false,
        font: { size: 10, color },
      })),
    };
  }, [onsetAt, peakAt, endAt, mode, t, fullscreen.active]);

  return (
    <FullscreenFrame state={fullscreen}>
      <div className="me-chart" data-testid="measure-events-chart">
        <div className="me-chart-tools">
          <FullscreenButton
            state={fullscreen}
            testId="measure-events-chart-fullscreen"
          />
        </div>
        <WheelZoomHint
          visible={wheelHint}
          radius={0}
          testId="measure-events-wheel-hint"
        />
        <Plot
          data={data as never}
          layout={layout as never}
          config={plotConfig}
          onInitialized={(_, div) => setGraphDiv(div as HTMLElement)}
          useResizeHandler
          className="me-chart-plot"
          style={{
            width: '100%',
            height: fullscreen.active ? '80vh' : `${CHART_HEIGHT}px`,
          }}
        />
      </div>
    </FullscreenFrame>
  );
};

export default MeasureEventChart;
