// Custom Plotly bundle with only the trace types this app renders.
// vite.config.ts aliases 'plotly.js/dist/plotly' (used by react-plotly.js) to
// this file, so the full ~4.8 MB bundle never ends up in the build.
// When a chart needs a new trace type, register it here.
import Plotly from 'plotly.js/lib/core';
import bar from 'plotly.js/lib/bar';
import heatmap from 'plotly.js/lib/heatmap';
// The scoreboard's donuts (QaScoreboardChart).
import pie from 'plotly.js/lib/pie';
import scatter from 'plotly.js/lib/scatter';
import scattergl from 'plotly.js/lib/scattergl';
import i18next from 'i18next';
import { type PlotLayoutFont, withPortalFont } from './styles/fonts';

Plotly.register([bar, heatmap, pie, scatter, scattergl]);

type PlotLayout = PlotLayoutFont & { separators?: string };

/**
 * Plotly's number separators (decimal, then thousands) for the portal's
 * language: "21,5" in German and Dutch, "21.5" in English. Read on every draw, so a
 * language switch applies on the next redraw. A layout that sets its own
 * keeps it.
 */
const plotSeparators = (language: string | undefined) =>
  /^(de|nl)/i.test(language ?? '') ? ',.' : '.,';

const withPortalDefaults = <T extends PlotLayout>(layout: T): T => {
  const completed = withPortalFont(layout);
  if (completed && typeof completed === 'object' && completed.separators == null) {
    completed.separators = plotSeparators(i18next.resolvedLanguage ?? i18next.language);
  }
  return completed;
};

type PlotFn = (
  el: unknown,
  dataOrFigure?: unknown,
  layout?: unknown,
  ...rest: unknown[]
) => unknown;

const fontWrapped = (plot: PlotFn): PlotFn =>
  function (el, dataOrFigure, layout, ...rest) {
    // react-plotly passes one figure object ({ data, layout, config });
    // direct callers pass (el, data, layout, config).
    // Without data (a bare redraw call) nothing is touched: a new layout
    // there would replace the chart's current one.
    if (Array.isArray(dataOrFigure)) {
      layout = withPortalDefaults((layout as PlotLayout) ?? {});
    } else if (dataOrFigure && typeof dataOrFigure === 'object') {
      const figure = dataOrFigure as { layout?: PlotLayout };
      figure.layout = withPortalDefaults(figure.layout ?? {});
    }
    return plot(el, dataOrFigure, layout, ...rest);
  };

const plotly = Plotly as unknown as Record<'react' | 'newPlot', PlotFn>;
plotly.react = fontWrapped(plotly.react.bind(Plotly));
plotly.newPlot = fontWrapped(plotly.newPlot.bind(Plotly));

export default Plotly;
