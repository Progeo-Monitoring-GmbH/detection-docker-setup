import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import useIsMobile from '../../components/ui/useIsMobile';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { SURFACE } from '../../styles/chartTheme';
import { baseLayout, plotConfig } from './chartTheme';
import {
  CLASS_COLORS,
  EVENT_CLASSES,
  type EventClass,
  type MeasureEventSummary,
} from './measureEvents';

const PIE_HEIGHT = 240;
/** A pie needs neither the mode bar nor a wheel zoom: the page scrolls over it. */
const PIE_CONFIG = { ...plotConfig, scrollZoom: false };

/** The slices: the classes with events, in the fixed class order (never by size). */
const pieSlices =(summary: MeasureEventSummary | null) =>
  EVENT_CLASSES.map((cls) => ({ cls, count: summary?.by_class[cls] ?? 0 })).filter(
    (slice) => slice.count > 0,
  );

type MeasureEventsPieProps = {
  summary: MeasureEventSummary | null;
  /** The class the list is filtered to (its slice pulled out), null: all. */
  selected: EventClass | null;
  /** A click on a slice filters the list to it - on the selected one again clears the filter. */
  onSelect: (cls: EventClass | null) => void;
};

/**
 * The events of the current filters (without the class filter) by the
 * detector's class: a donut with the total in the middle, each class in its
 * fixed colour (CLASS_COLORS), count and share on the slices. The legend
 * names the classes - on phones the slices do.
 */
const MeasureEventsPie = ({
  summary,
  selected,
  onSelect,
}: MeasureEventsPieProps) => {
  const { t } = useTranslation();
  const phone = useIsMobile();
  if (!summary) {
    return null;
  }
  const slices = pieSlices(summary);
  if (!slices.length) {
    return (
      <div
        className="me-pie me-pie--empty text-muted small"
        data-testid="measure-events-pie-empty"
      >
        {t('me_pie_empty')}
      </div>
    );
  }
  return (
    <div className="me-pie" data-testid="measure-events-pie">
      <div className="me-pie-title">
        {t('me_pie_title')}
        {selected && (
          <span className="me-pie-hint"> · {t('me_pie_clear_hint')}</span>
        )}
      </div>
      <PlotlyTouchScroll>
        <Plot
          className="me-pie-plot"
          data={[
            {
              type: 'pie',
              hole: 0.55,
              sort: false,
              direction: 'clockwise',
              labels: slices.map((slice) => t(`me_class_${slice.cls}`)),
              values: slices.map((slice) => slice.count),
              customdata: slices.map((slice) => slice.cls),
              marker: {
                colors: slices.map((slice) => CLASS_COLORS[slice.cls]),
                line: { color: SURFACE, width: 2 },
              },
              pull: slices.map((slice) => (slice.cls === selected ? 0.08 : 0)),
              texttemplate: phone
                ? '%{label}<br><b>%{value}</b> · %{percent}'
                : '<b>%{value}</b> · %{percent}',
              textposition: 'outside',
              automargin: true,
              hovertemplate:
                '%{label}: <b>%{value}</b> · %{percent}<extra></extra>',
            },
          ]}
          layout={baseLayout(PIE_HEIGHT, {
            margin: { l: 8, r: 8, t: 16, b: 16 },
            showlegend: !phone,
            legend: { orientation: 'v', x: 1, y: 0.5, font: { size: 12 } },
            annotations: [
              {
                text: `<b>${summary.total}</b>`,
                showarrow: false,
                font: { size: 18 },
                x: 0.5,
                y: 0.5,
                xref: 'paper',
                yref: 'paper',
              },
            ],
          })}
          config={PIE_CONFIG}
          style={{ width: '100%' }}
          useResizeHandler
          onClick={(event) => {
            const point = event.points?.[0] as
              | { customdata?: unknown; pointNumber?: number }
              | undefined;
            const cls = (point?.customdata ??
              slices[point?.pointNumber ?? -1]?.cls) as EventClass | undefined;
            if (cls && EVENT_CLASSES.includes(cls)) {
              onSelect(cls === selected ? null : cls);
            }
          }}
        />
      </PlotlyTouchScroll>
    </div>
  );
};

export default MeasureEventsPie;
