import type { Data } from 'plotly.js';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import useIsMobile from '../../components/ui/useIsMobile';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { SURFACE } from '../../styles/chartTheme';
import { baseLayout, plotConfig } from './chartTheme';
import {
  CLASS_COLORS,
  type EventClass,
  type MeasureEventSummary,
} from './measureEvents';
import { clickedClass, pieSlices } from './measureEventsPieData';

const PIE_HEIGHT = 240;
/** A pie needs neither the mode bar nor a wheel zoom: the page scrolls over it. */
const PIE_CONFIG = { ...plotConfig, scrollZoom: false };

type MeasureEventsPieProps = {
  summary: MeasureEventSummary | null;
  /** The class the list is filtered to (its slice pulled out), null: all. */
  selected: EventClass | null;
  /** A click on a slice filters the list to it - on the selected one again clears the filter. */
  onSelect: (cls: EventClass | null) => void;
};

type PieSlices = ReturnType<typeof pieSlices>;

/** The donut: each class in its colour, the selected slice pulled out, the names on the slices on phones. */
const pieTrace = (
  slices: PieSlices,
  selected: EventClass | null,
  phone: boolean,
  t: TFunction,
): Data => ({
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
  hovertemplate: '%{label}: <b>%{value}</b> · %{percent}<extra></extra>',
});

/** The total in the donut's middle, the legend beside it - not on phones. */
const pieLayout = (total: number, phone: boolean) =>
  baseLayout(PIE_HEIGHT, {
    margin: { l: 8, r: 8, t: 16, b: 16 },
    showlegend: !phone,
    legend: { orientation: 'v', x: 1, y: 0.5, font: { size: 12 } },
    annotations: [
      {
        text: `<b>${total}</b>`,
        showarrow: false,
        font: { size: 18 },
        x: 0.5,
        y: 0.5,
        xref: 'paper',
        yref: 'paper',
      },
    ],
  });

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
          data={[pieTrace(slices, selected, phone, t)]}
          layout={pieLayout(summary.total, phone)}
          config={PIE_CONFIG}
          useResizeHandler
          onClick={(event) => {
            const cls = clickedClass(event.points, slices);
            if (cls) {
              onSelect(cls === selected ? null : cls);
            }
          }}
        />
      </PlotlyTouchScroll>
    </div>
  );
};

export default MeasureEventsPie;
