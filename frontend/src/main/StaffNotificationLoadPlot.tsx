import type { Data } from 'plotly.js';
import Plot from 'react-plotly.js';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { PlotlyTouchScroll } from '../components/ui/wheelZoom';
import { INK, SEMANTIC, SERIES, SURFACE, baseLayout, plotConfig } from '../styles/chartTheme';
import { formatDate, toLocalIso } from './dateFormat';
import type { ActivityAnswer, LoadBucket } from './staffTimeline';

const PLOT_HEIGHT = 220;
/** Read-only bars: no mode bar, no wheel zoom - the page scrolls over the plot. */
const LOAD_CONFIG = { ...plotConfig, scrollZoom: false };

/**
 * The bars at the middle of their bucket, a bucket wide minus a gap; offline
 * below, alarm on top (alarm red: the portal's one alarm colour), with a 1px
 * surface line between the stacked parts. The escalations of a bucket: a
 * marker above its bar with their number.
 */
export const loadTraces = (load: LoadBucket[], bucketHours: number, t: TFunction): Data[] => {
  const width = bucketHours * 3600000;
  // Naive local times: Plotly shows a date string as it is written.
  const middles = load.map((bucket) => toLocalIso(Date.parse(bucket.start) + width / 2));
  const labels = load.map(
    (bucket) =>
      `${formatDate(bucket.start, 'weekdayDayMonth')} ${formatDate(bucket.start, 'time')}–${formatDate(Date.parse(bucket.start) + width, 'time')}`,
  );
  const bars = (key: 'offline' | 'alarm', color: string): Data => ({
    type: 'bar',
    name: t(`notification_kind_${key}`),
    x: middles,
    y: load.map((bucket) => bucket[key]),
    width: load.map(() => width * 0.82),
    customdata: labels,
    marker: { color, line: { color: SURFACE, width: 1 } },
    hovertemplate: `%{customdata}<br>${t(`notification_kind_${key}`)}: <b>%{y}</b><extra></extra>`,
  });
  const escalated = load.map((bucket, index) => ({ bucket, index })).filter(({ bucket }) => bucket.escalations > 0);
  const top = Math.max(1, ...load.map((bucket) => bucket.offline + bucket.alarm));
  return [
    bars('offline', SERIES),
    bars('alarm', SEMANTIC.alarm),
    {
      type: 'scatter',
      mode: 'text+markers',
      name: t('staff_timeline_escalations'),
      x: escalated.map(({ index }) => middles[index]),
      y: escalated.map(({ bucket }) => bucket.offline + bucket.alarm + top * 0.12),
      text: escalated.map(({ bucket }) => String(bucket.escalations)),
      textposition: 'top center',
      textfont: { color: INK, size: 11 },
      customdata: escalated.map(({ index }) => labels[index]),
      marker: { symbol: 'triangle-down', size: 9, color: INK },
      hovertemplate: `%{customdata}<br>${t('staff_timeline_escalations')}: <b>%{text}</b><extra></extra>`,
    },
  ];
};

/**
 * "Offene Fälle, letzte 7 Tage": how many cases were open per 6 hours,
 * offline and alarm stacked, the escalations marked above the bars.
 */
const StaffNotificationLoadPlot = ({ activity }: { activity: ActivityAnswer }) => {
  const { t } = useTranslation();
  const { load, bucket_hours: bucketHours } = activity;
  const top = Math.max(1, ...load.map((bucket) => bucket.offline + bucket.alarm));
  return (
    <section className="staff-timeline-section" data-testid="staff-timeline-load">
      <h6 className="staff-timeline-heading">
        {t('staff_timeline_load_title', { days: activity.days })}
        <span className="staff-timeline-note">{t('staff_timeline_load_hint', { hours: bucketHours })}</span>
      </h6>
      <PlotlyTouchScroll>
        <Plot
          data={loadTraces(load, bucketHours, t)}
          layout={baseLayout(PLOT_HEIGHT, {
            barmode: 'stack',
            showlegend: true,
            // Offline, alarm, escalations - as drawn from the bottom up (stacked bars reverse it otherwise).
            legend: { orientation: 'h', x: 0, y: 1.12, traceorder: 'normal', font: { size: 12 } },
            margin: { l: 8, r: 12, t: 28, b: 8 },
            xaxis: {
              type: 'date',
              tickformat: '%d.%m.',
              dtick: 86400000,
              fixedrange: true,
            },
            yaxis: {
              rangemode: 'tozero',
              range: [0, top * 1.35],
              dtick: top <= 5 ? 1 : undefined,
              fixedrange: true,
            },
          })}
          config={LOAD_CONFIG}
          useResizeHandler
          className="staff-timeline-plot"
        />
      </PlotlyTouchScroll>
    </section>
  );
};

export default StaffNotificationLoadPlot;
