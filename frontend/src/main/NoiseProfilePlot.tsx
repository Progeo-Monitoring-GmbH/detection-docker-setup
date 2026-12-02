import { useTranslation } from 'react-i18next';
import MeasurementCompareTooltip from '../components/device/MeasurementCompareTooltip';
import type { KeyHint } from '../components/ui/KeyHints';
import { gridValuesOf } from './thresholdMixer';
import { childTestId } from '../testIds';
import './NoiseProfile.css';
import { type Masks, plotTooltip, type Reference, tooltipCorner } from './noiseProfilePlotModel';
import useNoiseProfilePlot from './useNoiseProfilePlot';
import { NoiseProfilePlotArea, NoiseProfilePlotGutter, NoiseProfilePlotLegend } from './NoiseProfilePlotParts';

type NoiseProfilePlotProps = {
  mask_e: number[];
  mask_w: number[];
  /** Called once a drag (or a key press) ends - the plots reclean only then. */
  onChange: (masks: Masks) => void;
  /** A raw measurement's EP / WP, drawn dashed for orientation. */
  reference?: Reference | null;
  /** Keys the surrounding editor handles too (Strg + Z) - listed with the plot's. */
  extraKeyHints?: KeyHint[];
  /** data-testid of the plot (default "noise-profile-plot"); its area is "<testId>-area". */
  testId?: string;
};

/**
 * A Störungsprofil as a plot: per sensor the EP mask (red) and the WP mask
 * (blue), a raw measurement dashed behind them. Press on a sensor near a line
 * and drag up / down - across sensors it paints them; Shift moves EP and WP
 * together. ↑/↓ nudge the last touched value (Shift: by 10), ←/→ step to the
 * next sensor. Hovering shows the sensor's values (tooltip, as in the
 * measurement plot) and highlights the nearest line - its legend entry too.
 */
const NoiseProfilePlot = ({
  mask_e,
  mask_w,
  onChange,
  reference = null,
  extraKeyHints = [],
  testId = 'noise-profile-plot',
}: NoiseProfilePlotProps) => {
  const { t } = useTranslation();
  const plot = useNoiseProfilePlot({ mask_e, mask_w, onChange, reference });
  const { state, geometry: g, lit } = plot;
  const gridValues = gridValuesOf(g.scale / 1.2).filter((value) => value <= g.scale);

  return (
    <div data-testid={testId}>
      <NoiseProfilePlotLegend
        lit={lit}
        hasReference={!!reference}
        onLegendHover={state.setLegendHover}
        focused={state.focused}
        focus={state.focus}
        extraKeyHints={extraKeyHints}
        testId={testId}
      />
      <div ref={plot.wrapRef} className="d-flex noise-plot-body">
        <NoiseProfilePlotGutter gridValues={gridValues} toY={g.toY} />
        <div
          ref={plot.scrollerRef}
          tabIndex={0}
          role="group"
          aria-label={t('noise_profile_plot_label')}
          data-testid={childTestId(testId, 'scroller')}
          onKeyDown={plot.onKeyDown}
          onFocus={() => state.setFocused(true)}
          onBlur={() => state.setFocused(false)}
          className={`noise-plot-scroller${state.focused ? ' noise-plot-scroller--focused' : ''}`}
        >
          <NoiseProfilePlotArea plot={plot} reference={reference} gridValues={gridValues} testId={testId} />
        </div>
        {state.hovered != null && !state.drag && (
          <MeasurementCompareTooltip
            tooltip={plotTooltip(t, g.masks, reference, state.hovered)}
            testId={childTestId(testId, 'tooltip')}
            activeKey={lit === 'ref' ? 'ref' : lit}
            style={tooltipCorner(state.tooltipLeft)}
          />
        )}
      </div>
    </div>
  );
};

export default NoiseProfilePlot;
