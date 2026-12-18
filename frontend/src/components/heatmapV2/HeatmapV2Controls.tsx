import { Button, Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SegmentedControl from '../ui/kit/SegmentedControl';
import type { MapLayers } from './heatmapV2MapCanvas';
import { ValidationResult } from './HeatmapV2Parts';
import type { Display } from './heatmapV2Model';
import type { ChangeSettings, Settings } from './heatmapV2Settings';
import { QUANTITIES, type Direction, type Quantity, type TimeMode } from './heatmapV2Types';
import { LOCAL_COUNTS, METHODS, type Method, type Peak } from './potentialInterpolation';
import type { CrossValidation } from './useHeatmapV2Jobs';
import type { TimeControlState } from './useHeatmapV2Time';

const INTERVALS = [1, 2, 5, 10, 20, 50, 100];

type Range = { min: number; max: number };
type SettingsProps = { settings: Settings; change: ChangeSettings };

const toLocalInput = (ms: number) => {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** T1 and the direction of the difference. */
const DifferenceFields = ({ controls }: { controls: TimeControlState }) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Group className="heatmap-v2-field">
        <Form.Label>{t('heatmap_v2_t1')}</Form.Label>
        <Form.Control
          size="sm"
          type="datetime-local"
          value={toLocalInput(controls.t1)}
          onChange={(event) => {
            const value = new Date(event.target.value).getTime();
            if (Number.isFinite(value)) controls.setT1(value);
          }}
          data-testid="heatmap-v2-t1"
        />
      </Form.Group>
      <SegmentedControl
        options={[
          { value: 'd+', label: 'T2 − T1' },
          { value: 'd-', label: 'T1 − T2' },
        ]}
        value={controls.direction}
        onChange={(value) => controls.setDirection(value as Direction)}
        testId="heatmap-v2-direction"
      />
    </>
  );
};

/** What the server is asked for: mode, quantity, count, ratio - and T1 and the direction of a difference. */
export const TimeControls = ({ controls }: { controls: TimeControlState }) => {
  const { t } = useTranslation();
  const { mode, setMode, quantity, setQuantity, count, setCount, ratio, setRatio } = controls;
  return (
    <div className="heatmap-v2-group">
      <SegmentedControl
        options={[
          { value: 'average', label: t('heatmap_v2_mode_average') },
          { value: 'animation', label: t('heatmap_v2_mode_animation') },
          { value: 'difference', label: t('heatmap_v2_mode_difference') },
        ]}
        value={mode}
        onChange={(value) => setMode(value as TimeMode)}
        testId="heatmap-v2-mode"
      />
      <Form.Group className="heatmap-v2-field">
        <Form.Label>{t('heatmap_v2_quantity')}</Form.Label>
        <Form.Select size="sm" value={quantity} onChange={(event) => setQuantity(event.target.value as Quantity)} data-testid="heatmap-v2-quantity">
          {QUANTITIES.map((value) => (
            <option key={value} value={value}>
              {t(`heatmap_v2_quantity_${value}`)}
            </option>
          ))}
        </Form.Select>
      </Form.Group>
      <Form.Group className="heatmap-v2-field">
        <Form.Label>{t('heatmap_v2_count')}</Form.Label>
        <Form.Control
          size="sm"
          type="number"
          min={1}
          max={1000}
          value={count}
          onChange={(event) => setCount(Math.max(1, Math.min(1000, Number(event.target.value) || 1)))}
          data-testid="heatmap-v2-count"
        />
      </Form.Group>
      <Form.Check
        id="heatmap-v2-ratio"
        label={t('heatmap_v2_ratio')}
        checked={ratio}
        onChange={(event) => setRatio(event.target.checked)}
      />
      {mode === 'difference' && <DifferenceFields controls={controls} />}
    </div>
  );
};

/** The potential's colour scale: min-max with a power, or linear up to an upper value. */
const PotentialScale = ({ settings, change, range }: SettingsProps & { range: Range | null }) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Check id="heatmap-v2-normalize" label={t('heatmap_v2_normalize')} checked={settings.normalize} onChange={(event) => change({ normalize: event.target.checked })} />
      {settings.normalize ? (
        <Form.Group className="heatmap-v2-field">
          <Form.Label>
            {t('heatmap_v2_power')}: <strong>{settings.power.toFixed(1)}</strong>
          </Form.Label>
          <Form.Range min={1} max={10} step={0.1} value={settings.power} onChange={(event) => change({ power: Number(event.target.value) })} />
        </Form.Group>
      ) : (
        <Form.Group className="heatmap-v2-field">
          <Form.Label>{t('heatmap_v2_upper')}</Form.Label>
          <Form.Control
            size="sm"
            type="number"
            value={settings.upper ?? range?.max ?? 0}
            onChange={(event) => change({ upper: event.target.value === '' ? null : Number(event.target.value) })}
          />
        </Form.Group>
      )}
    </>
  );
};

type DisplayControlsProps = SettingsProps & { surface: boolean; range: Range | null; unit: string };

/** What the map shows and its colour scale, the filter and the points. */
export const DisplayControls = ({ settings, change, surface, range, unit }: DisplayControlsProps) => {
  const { t } = useTranslation();
  const display = settings.display;
  const displayOptions: Display[] = surface ? ['potential', 'quality', 'calm', 'gradient'] : ['potential', 'quality', 'calm'];
  return (
    <div className="heatmap-v2-group">
      <Form.Group className="heatmap-v2-field">
        <Form.Label>{t('heatmap_v2_display')}</Form.Label>
        <Form.Select size="sm" value={display} onChange={(event) => change({ display: event.target.value as Display })} data-testid="heatmap-v2-display">
          {displayOptions.map((value) => (
            <option key={value} value={value}>
              {t(`heatmap_v2_display_${value}`)}
            </option>
          ))}
        </Form.Select>
      </Form.Group>
      {display === 'potential' && <PotentialScale settings={settings} change={change} range={range} />}
      {display === 'gradient' && (
        <Form.Group className="heatmap-v2-field">
          <Form.Label>{t('heatmap_v2_gradient_limit', { unit })}</Form.Label>
          <Form.Control
            size="sm"
            type="number"
            min={0}
            placeholder={t('heatmap_v2_auto')}
            value={settings.gradientLimit ?? ''}
            onChange={(event) => change({ gradientLimit: event.target.value === '' ? null : Number(event.target.value) })}
          />
        </Form.Group>
      )}
      <Form.Group className="heatmap-v2-field">
        <Form.Label>
          {t('heatmap_v2_filter')}: <strong>{settings.filter} %</strong>
        </Form.Label>
        <Form.Range min={0} max={100} step={1} value={settings.filter} onChange={(event) => change({ filter: Number(event.target.value) })} />
      </Form.Group>
      <Form.Check id="heatmap-v2-points" label={t('heatmap_v2_show_points')} checked={settings.showPoints} onChange={(event) => change({ showPoints: event.target.checked })} />
    </div>
  );
};

/** The interpolation method - with λ (smoothing) or the neighbour count (local). */
const MethodFields = ({ settings, change }: SettingsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Group className="heatmap-v2-field">
        <Form.Label>{t('heatmap_v2_method')}</Form.Label>
        <Form.Select size="sm" value={settings.method} onChange={(event) => change({ method: event.target.value as Method })} data-testid="heatmap-v2-method">
          {METHODS.map((value) => (
            <option key={value} value={value}>
              {t(`heatmap_v2_method_${value}`)}
            </option>
          ))}
        </Form.Select>
      </Form.Group>
      {settings.method === 'smooth' && (
        <Form.Group className="heatmap-v2-field">
          <Form.Label>
            λ: <strong>{settings.lambda}</strong>
          </Form.Label>
          <div className="heatmap-v2-inline">
            <Form.Range min={0} max={0.1} step={0.0005} value={settings.lambda} onChange={(event) => change({ lambda: Number(event.target.value) })} />
            <Form.Control size="sm" type="number" min={0} max={0.1} step={0.0005} value={settings.lambda} onChange={(event) => change({ lambda: Math.max(0, Math.min(0.1, Number(event.target.value) || 0)) })} />
          </div>
        </Form.Group>
      )}
      {settings.method === 'local' && (
        <Form.Group className="heatmap-v2-field">
          <Form.Label>{t('heatmap_v2_local_count')}</Form.Label>
          <Form.Select size="sm" value={settings.localCount} onChange={(event) => change({ localCount: Number(event.target.value) })}>
            {LOCAL_COUNTS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Form.Select>
        </Form.Group>
      )}
    </>
  );
};

/** The surface's visibility and transparency, the isolines' interval, colour and width. */
const IsolineDetails = ({ settings, change, contourNote }: SettingsProps & { contourNote: string | null }) => {
  const { t } = useTranslation();
  return (
    <details className="heatmap-v2-details">
      <summary>{t('heatmap_v2_isolines_surface')}</summary>
      <Form.Check id="heatmap-v2-surface" label={t('heatmap_v2_show_surface')} checked={settings.showSurface} onChange={(event) => change({ showSurface: event.target.checked })} />
      <Form.Group className="heatmap-v2-field">
        <Form.Label>
          {t('heatmap_v2_transparency')}: <strong>{settings.transparency.toFixed(1)} %</strong>
        </Form.Label>
        <Form.Range min={0} max={100} step={0.1} value={settings.transparency} onChange={(event) => change({ transparency: Number(event.target.value) })} />
      </Form.Group>
      <Form.Check id="heatmap-v2-isolines" label={t('heatmap_v2_isolines')} checked={settings.isolines} onChange={(event) => change({ isolines: event.target.checked })} />
      {settings.isolines && (
        <div className="heatmap-v2-inline">
          <Form.Select size="sm" value={String(settings.interval)} onChange={(event) => change({ interval: event.target.value === 'auto' ? 'auto' : Number(event.target.value) })} aria-label={t('heatmap_v2_interval')}>
            <option value="auto">{t('heatmap_v2_auto')}</option>
            {INTERVALS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Form.Select>
          <Form.Select size="sm" value={settings.contourColor} onChange={(event) => change({ contourColor: event.target.value as MapLayers['contourColor'] })} aria-label={t('heatmap_v2_line_color')}>
            <option value="auto">{t('heatmap_v2_line_auto')}</option>
            <option value="black">{t('heatmap_v2_line_black')}</option>
            <option value="white">{t('heatmap_v2_line_white')}</option>
          </Form.Select>
          <Form.Select size="sm" value={settings.contourWidth} onChange={(event) => change({ contourWidth: Number(event.target.value) })} aria-label={t('heatmap_v2_line_width')}>
            {[0.5, 1, 1.5, 2, 3].map((value) => (
              <option key={value} value={value}>
                {value} px
              </option>
            ))}
          </Form.Select>
        </div>
      )}
      {contourNote && <div className="small text-muted">{contourNote}</div>}
    </details>
  );
};

/** M1-M5 with their value and place - at the edge, or above the highest point. */
const PeakList = ({ peaks, unit, range }: { peaks: Peak[]; unit: string; range: Range | null }) => {
  const { t } = useTranslation();
  return (
    <ol className="heatmap-v2-peaklist">
      {peaks.map((peak, index) => (
        <li key={index}>
          <strong>{`M${index + 1}`}</strong> {peak.value.toFixed(2)} {unit} · x {peak.x.toFixed(2)} m, y {peak.y.toFixed(2)} m
          {peak.edge && ` · ${t('heatmap_v2_peak_edge')}`}
          {range && peak.value > range.max + 1e-8 && ` · ${t('heatmap_v2_peak_above')}`}
        </li>
      ))}
    </ol>
  );
};

type ValidationControlsProps = { cv: CrossValidation; siteCount: number; percent: boolean };

/** Start (with its progress) and cancel the cross validation, then its result. */
const ValidationControls = ({ cv, siteCount, percent }: ValidationControlsProps) => {
  const { t } = useTranslation();
  const { validation } = cv;
  return (
    <>
      <Button size="sm" variant="outline-secondary" onClick={cv.validate} disabled={siteCount < 4 || validation?.running} data-testid="heatmap-v2-validate">
        {validation?.running ? (
          <>
            <Spinner size="sm" animation="border" /> {t('heatmap_v2_cv_running', { done: validation.progress, total: siteCount })}
          </>
        ) : (
          t('heatmap_v2_cv')
        )}
      </Button>
      {validation?.running && (
        <Button size="sm" variant="link" onClick={cv.cancel}>
          {t('heatmap_v2_cancel')}
        </Button>
      )}
      {validation?.result && <ValidationResult validation={validation.result} percent={percent} />}
    </>
  );
};

type SurfaceControlsProps = SettingsProps &
  ValidationControlsProps & {
    isStaff: boolean;
    contourNote: string | null;
    /** The maxima above the filter. */
    peaks: Peak[];
    unit: string;
    range: Range | null;
  };

/** The analysis of the surface: fading, the maxima, their course (staff) and the cross validation. */
const AnalysisDetails = ({ settings, change, isStaff, peaks, unit, range, cv, siteCount, percent }: SurfaceControlsProps) => {
  const { t } = useTranslation();
  return (
    <details className="heatmap-v2-details">
      <summary>{t('heatmap_v2_analysis')}</summary>
      <Form.Check id="heatmap-v2-fade" label={t('heatmap_v2_fade')} checked={settings.fade} onChange={(event) => change({ fade: event.target.checked })} />
      <Form.Check id="heatmap-v2-peaks" label={t('heatmap_v2_peaks')} checked={settings.peaks} onChange={(event) => change({ peaks: event.target.checked })} />
      {isStaff && (
        <Form.Check id="heatmap-v2-tracks" label={t('heatmap_v2_tracks')} checked={settings.tracks} onChange={(event) => change({ tracks: event.target.checked })} data-testid="heatmap-v2-tracks-toggle" />
      )}
      {settings.peaks && peaks.length > 0 && <PeakList peaks={peaks} unit={unit} range={range} />}
      <ValidationControls cv={cv} siteCount={siteCount} percent={percent} />
    </details>
  );
};

/** The surface's controls: the method, isolines and surface, the analysis. */
export const SurfaceControls = (props: SurfaceControlsProps) => (
  <div className="heatmap-v2-group">
    <MethodFields settings={props.settings} change={props.change} />
    <IsolineDetails settings={props.settings} change={props.change} contourNote={props.contourNote} />
    <AnalysisDetails {...props} />
  </div>
);
