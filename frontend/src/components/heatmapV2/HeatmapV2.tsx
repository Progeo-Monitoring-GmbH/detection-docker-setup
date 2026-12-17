import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, ButtonGroup, Form, Spinner, Table } from 'react-bootstrap';
import { PauseFill, PlayFill, SkipBackwardFill, SkipEndFill, SkipStartFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import usePermissions from '../../../hooks/usePermissions';
import { formatDate } from '../../main/dateFormat';
import SegmentedControl from '../ui/kit/SegmentedControl';
import HeatmapV2Map, { fullView, type MapLayers } from './HeatmapV2Map';
import HeatmapV2Table from './HeatmapV2Table';
import {
  DEFAULT_COLOR,
  autoStep,
  contours,
  gradientGrid,
  legendTicks,
  rowsOf,
  sitesOf,
  tableRows,
  thresholdOf,
  valueRange,
  type ColorSettings,
  type Display,
  type Segment,
} from './heatmapV2Model';
import { NO_LIMITS, buildField, limitsOf } from './heatField';
import { EMPTY_MARKERS, type Markers } from './heatmapV2Markers';
import { JobSlot, type GridResult } from './interpolationJobs';
import {
  DEFAULT_LAMBDA,
  DEFAULT_LOCAL_COUNT,
  LOCAL_COUNTS,
  METHODS,
  color,
  type Grid,
  type Method,
  type Peak,
  type Validation,
  type View,
} from './potentialInterpolation';
import { QUANTITIES, type Direction, type Quantity, type TimeMode, type V2Request } from './heatmapV2Types';
import useHeatmapV2 from './useHeatmapV2';
import './HeatmapV2.css';

const DAY_MS = 86_400_000;
/** Raster widths: a quick preview, then the refined one after a moment of rest (spec 10.2). */
const PREVIEW_WIDTH = 301;
const REFINED_WIDTH = 602;
const REFINE_AFTER_MS = 260;
const PLAY_STEP_MS = 1000;
const INTERVALS = [1, 2, 5, 10, 20, 50, 100];

type Settings = ColorSettings & {
  method: Method;
  lambda: number;
  localCount: number;
  showSurface: boolean;
  transparency: number;
  fade: boolean;
  isolines: boolean;
  interval: number | 'auto';
  contourColor: MapLayers['contourColor'];
  contourWidth: number;
  peaks: boolean;
  showPoints: boolean;
};

const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_COLOR,
  method: 'cubic',
  lambda: DEFAULT_LAMBDA,
  localCount: DEFAULT_LOCAL_COUNT,
  showSurface: true,
  transparency: 17.6,
  fade: false,
  isolines: false,
  interval: 'auto',
  contourColor: 'auto',
  contourWidth: 1,
  peaks: false,
  showPoints: false,
};

type HeatmapV2Props = {
  locationId: number;
  planId: number | null;
  /** The time picked on the page (the measurement charts) - the frame's time; null: now. */
  time: number | null;
  /** The page's period: the animation runs over it. */
  rangeDays: number;
  /** The sensors picked for the time series (the page's selection). */
  selectedPositions: number[];
  onSensorClick: (nr: number) => void;
};

const toLocalInput = (ms: number) => {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** The colour scale with five ticks, the unit and what the map is made of. */
const Legend = ({
  settings,
  range,
  gradientLimit,
  unit,
  lines,
}: {
  settings: ColorSettings;
  range: { min: number; max: number };
  gradientLimit: number;
  unit: string;
  lines: string[];
}) => {
  const stops = [0, 1 / 3, 2 / 3, 1].map((t) => `rgb(${color(t).join(',')}) ${t * 100}%`).join(', ');
  const percent = settings.display === 'quality' || settings.display === 'calm';
  return (
    <div className="heatmap-v2-legend" data-testid="heatmap-v2-legend">
      <div className="heatmap-v2-legend-bar" style={{ background: `linear-gradient(to right, ${stops})` }} />
      <div className="heatmap-v2-legend-ticks">
        {legendTicks(settings, range, gradientLimit).map(({ t, value }) => (
          <span key={t}>{percent ? `${Math.round(value * 100)} %` : value.toFixed(Math.abs(value) < 10 ? 2 : 1)}</span>
        ))}
      </div>
      <div className="heatmap-v2-legend-unit">{unit}</div>
      {lines.map((line) => (
        <div key={line} className="heatmap-v2-legend-line">
          {line}
        </div>
      ))}
    </div>
  );
};

/** The cross validation: every site left out once, the five methods' errors (spec 7.2). */
const ValidationResult = ({ validation, percent }: { validation: Validation; percent: boolean }) => {
  const { t } = useTranslation();
  const factor = percent ? 100 : 1;
  const rows = [...validation.rows].sort((a, b) => a.sum - b.sum);
  return (
    <div className="heatmap-v2-validation" data-testid="heatmap-v2-validation">
      <div className="small">
        {t('heatmap_v2_cv_counts', { used: validation.used, outside: validation.outside, failed: validation.failed })}
      </div>
      {validation.used > 0 && (
        <Table size="sm" className="mb-0">
          <thead>
            <tr>
              <th>{t('heatmap_v2_method')}</th>
              <th>MAE</th>
              <th>Max</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.method}>
                <td>{t(`heatmap_v2_method_${row.method}`)}</td>
                <td>
                  <strong>{((row.sum / validation.used) * factor).toFixed(3)}</strong>
                </td>
                <td>{(row.max * factor).toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
};

/**
 * Heatmap v2 - the reference viewer's method (legacyPro showHeatmap1.php,
 * spec ProGeo_Heatmap_Spezifikation.md) in the portal: one frame per
 * time (the last N runs per device up to it), an animation over the page's
 * period or the difference T2 - T1, interpolated by one of five methods
 * (potentialInterpolation.ts) inside the plan's heat limitations
 * (heatField.ts - areas, cut-outs, hard borders; else the points' hull). Products
 * without a surface (smartex is, vt, ...) get one coloured circle per point.
 * The exclusions are the location's (saved for everyone); the markings are
 * computed anew for every frame.
 */
const HeatmapV2 = ({ locationId, planId, time, rangeDays, selectedPositions, onSensorClick }: HeatmapV2Props) => {
  const { t } = useTranslation();
  const { hasPermission } = usePermissions();
  const canExclude = hasPermission('module_heatmap_advanced');
  const [now] = useState(() => Date.now());
  const [mode, setMode] = useState<TimeMode>('average');
  const [quantity, setQuantity] = useState<Quantity>('diff');
  const [count, setCount] = useState(1);
  const [ratio, setRatio] = useState(false);
  const [direction, setDirection] = useState<Direction>('d+');
  const end = time ?? now;
  const [t1, setT1] = useState(() => end - DAY_MS);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const change = (patch: Partial<Settings>) => setSettings((current) => ({ ...current, ...patch }));

  const request: V2Request = useMemo(
    () => ({
      mode,
      quantity,
      count,
      ratio,
      direction,
      planId,
      times: mode === 'average' ? [end] : mode === 'animation' ? [end - rangeDays * DAY_MS, end] : [t1, end],
    }),
    [mode, quantity, count, ratio, direction, planId, end, rangeDays, t1],
  );
  const { data, problem, loading, exclusions, saving, saveExclusions } = useHeatmapV2(locationId, request);

  // Animation: the shown frame, playing or not.
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const frames = data?.frames ?? [];
  const frameCount = frames.length;
  useEffect(() => {
    setFrameIndex(mode === 'animation' ? Math.max(0, frameCount - 1) : 0);
    setPlaying(false);
  }, [data, mode, frameCount]);
  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setInterval(() => {
      setFrameIndex((index) => {
        if (index + 1 >= frameCount) {
          setPlaying(false);
          return index;
        }
        return index + 1;
      });
    }, PLAY_STEP_MS);
    return () => window.clearInterval(timer);
  }, [playing, frameCount]);
  const frame = frames[Math.min(frameIndex, frameCount - 1)] ?? null;

  const excluded = useMemo(() => new Set(exclusions?.points ?? []), [exclusions]);
  const selected = useMemo(() => new Set(selectedPositions), [selectedPositions]);
  const display: Display = settings.display;
  const rows = useMemo(() => (data && frame ? rowsOf(data, frame, excluded, display) : []), [data, frame, excluded, display]);
  const sites = useMemo(() => sitesOf(rows), [rows]);
  const range = useMemo(() => valueRange(rows), [rows]);
  const surface = data?.drawing === 'surface';
  const plan = data?.lageplan ?? null;

  // The visible part of the plan; a new plan starts with all of it.
  const [view, setView] = useState<View | null>(null);
  // Markers for the on-site check: kept while the viewer is open (frames and
  // times change underneath them), dropped with another plan.
  const [markers, setMarkers] = useState<Markers>(EMPTY_MARKERS);
  const planKey = plan ? `${plan.id}:${plan.width}x${plan.height}` : null;
  useEffect(() => {
    setView(plan ? fullView(plan) : null);
    setMarkers(EMPTY_MARKERS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey]);

  // The plan's heat limitations (Lageplan wizard) bound the field - in metres.
  const limits = useMemo(() => (plan ? limitsOf(plan) : NO_LIMITS), [plan]);

  // The field on the main thread: the table's estimates and the pointer's value.
  const fitted = useMemo(() => {
    const areas = limits.areas.length > 0;
    if (!surface || (!areas && sites.length < 3) || !sites.length) {
      return { field: null, error: sites.length && surface ? 'few' : null };
    }
    try {
      const fit = { method: settings.method, lambda: settings.lambda, count: settings.localCount };
      return { field: buildField(sites, fit, limits), error: null };
    } catch (error) {
      return { field: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [surface, sites, settings.method, settings.lambda, settings.localCount, limits]);
  const estimates = useMemo(() => {
    const out = new Map<number, number>();
    if (!fitted.field) return out;
    for (const row of rows) {
      if (row.excluded) continue;
      const value = fitted.field.evaluate(row.x_m, row.y_m);
      if (value != null) out.set(row.nr, value);
    }
    return out;
  }, [fitted.field, rows]);
  const valueAt = useCallback((x: number, y: number) => fitted.field?.evaluate(x, y) ?? null, [fitted.field]);

  // The raster of the view in the worker: a preview, then refined.
  const gridSlot = useRef(new JobSlot());
  const peakSlot = useRef(new JobSlot());
  const cvSlot = useRef(new JobSlot());
  const [grid, setGrid] = useState<GridResult | null>(null);
  const [gridError, setGridError] = useState<string | null>(null);
  useEffect(() => {
    const slot = gridSlot.current;
    if (!surface || !plan || !view || !fitted.field) {
      slot.cancel();
      setGrid(null);
      return undefined;
    }
    const job = (width: number) => ({
      kind: 'grid' as const,
      sites,
      method: settings.method,
      lambda: settings.lambda,
      count: settings.localCount,
      k: plan.calibration,
      view,
      width,
      height: Math.max(1, Math.round((width * view.h) / view.w)),
      plan: { w: plan.width, h: plan.height },
      fade: settings.fade,
      limits,
    });
    let cancelled = false;
    const run = (width: number) =>
      slot.run(job(width)).then(
        (result) => {
          if (!cancelled && result?.kind === 'grid') {
            setGrid(result);
            setGridError(null);
          }
        },
        (error: Error) => !cancelled && setGridError(error.message),
      );
    void run(PREVIEW_WIDTH);
    const refine = window.setTimeout(() => void run(REFINED_WIDTH), playing ? 1150 : REFINE_AFTER_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(refine);
    };
  }, [surface, plan, view, fitted.field, sites, settings.method, settings.lambda, settings.localCount, settings.fade, playing, limits]);

  // M1-M5 on the whole plan (fixed raster - zoom doesn't move them).
  const [peaks, setPeaks] = useState<Peak[] | null>(null);
  useEffect(() => {
    const slot = peakSlot.current;
    if (!settings.peaks || !surface || !plan || !fitted.field) {
      slot.cancel();
      setPeaks(null);
      return;
    }
    void slot
      .run({ kind: 'peaks', sites, method: settings.method, lambda: settings.lambda, count: settings.localCount, k: plan.calibration, plan: { w: plan.width, h: plan.height }, limits })
      .then((result) => result?.kind === 'peaks' && setPeaks(result.peaks), () => setPeaks(null));
  }, [settings.peaks, surface, plan, fitted.field, sites, settings.method, settings.lambda, settings.localCount, limits]);

  const threshold = range ? thresholdOf(settings, range.max) : null;
  const shownPeaks = useMemo(
    () => (peaks ?? []).filter((peak) => threshold == null || peak.value >= threshold),
    [peaks, threshold],
  );

  // Gradient and isolines of the current raster.
  const derived = useMemo(() => {
    const out: { gradient: Float64Array | null; gradientLimit: number; contours: Segment[]; contourNote: string | null } = {
      gradient: null,
      gradientLimit: 0,
      contours: [],
      contourNote: null,
    };
    const g: Grid | undefined = grid?.grid;
    if (!g || !plan || !view || !range) return out;
    if (display === 'gradient') {
      const cellW = (view.w / g.width) * plan.meters_per_pixel;
      const cellH = (view.h / g.height) * plan.meters_per_pixel;
      out.gradient = gradientGrid(g, cellW, cellH);
      let max = 0;
      for (const value of out.gradient) if (Number.isFinite(value)) max = Math.max(max, value);
      out.gradientLimit = settings.gradientLimit && settings.gradientLimit > 0 ? settings.gradientLimit : max;
    }
    if (settings.isolines) {
      const step = settings.interval === 'auto' ? autoStep(range.min, range.max) : settings.interval;
      if (!(range.max > range.min)) out.contourNote = t('heatmap_v2_contours_constant');
      else {
        try {
          out.contours = contours(g, step, threshold);
        } catch {
          out.contourNote = t('heatmap_v2_contours_too_many');
        }
      }
    }
    return out;
  }, [grid, plan, view, range, display, settings.gradientLimit, settings.isolines, settings.interval, threshold, t]);

  // Cross validation on request (stops the animation).
  const [validation, setValidation] = useState<{ result: Validation | null; progress: number; running: boolean } | null>(null);
  const validate = () => {
    setPlaying(false);
    setValidation({ result: null, progress: 0, running: true });
    void cvSlot.current
      .run({ kind: 'cv', sites, method: settings.method, lambda: settings.lambda, count: settings.localCount, limits }, (n) =>
        setValidation((current) => (current ? { ...current, progress: n } : current)),
      )
      .then(
        (result) => result?.kind === 'cv' && setValidation({ result: result.validation, progress: sites.length, running: false }),
        () => setValidation(null),
      );
  };
  // Another frame, method or exclusion: the comparison no longer applies.
  useEffect(() => {
    cvSlot.current.cancel();
    setValidation(null);
  }, [sites, settings.method, settings.lambda, settings.localCount, limits]);
  useEffect(() => {
    const slots = [gridSlot.current, peakSlot.current, cvSlot.current];
    return () => slots.forEach((slot) => slot.cancel());
  }, []);

  const meta = frame?.meta ?? null;
  const percentDisplay = display === 'quality' || display === 'calm';
  const unit = percentDisplay
    ? '%'
    : display === 'gradient'
      ? `${meta?.value_unit ?? 'mV'}/m`
      : (meta?.value_unit ?? 'mV');
  const toggleExclude = (nr: number, exclude: boolean) => {
    const next = new Set(excluded);
    if (exclude) next.add(nr);
    else next.delete(nr);
    saveExclusions([...next].sort((a, b) => a - b));
  };

  const timeControls = (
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
      {mode === 'difference' && (
        <>
          <Form.Group className="heatmap-v2-field">
            <Form.Label>{t('heatmap_v2_t1')}</Form.Label>
            <Form.Control
              size="sm"
              type="datetime-local"
              value={toLocalInput(t1)}
              onChange={(event) => {
                const value = new Date(event.target.value).getTime();
                if (Number.isFinite(value)) setT1(value);
              }}
              data-testid="heatmap-v2-t1"
            />
          </Form.Group>
          <SegmentedControl
            options={[
              { value: 'd+', label: 'T2 − T1' },
              { value: 'd-', label: 'T1 − T2' },
            ]}
            value={direction}
            onChange={(value) => setDirection(value as Direction)}
            testId="heatmap-v2-direction"
          />
        </>
      )}
    </div>
  );

  const frameInfo = meta && (
    <div className="heatmap-v2-frameinfo" data-testid="heatmap-v2-frameinfo">
      <div>
        <strong>{meta.value_label}</strong> · {data?.lageplan.name}
      </div>
      {meta.mode === 'difference' ? (
        <div>
          {t('heatmap_v2_difference_info', {
            t1: meta.from != null ? formatDate(meta.from, 'dateTimeSeconds') : '—',
            t2: meta.to != null ? formatDate(meta.to, 'dateTimeSeconds') : '—',
            n1: meta.count_t1 ?? 0,
            n2: meta.count_t2 ?? 0,
          })}{' '}
          <strong>{meta.direction === 'd-' ? 'T1 − T2' : 'T2 − T1'}</strong>
        </div>
      ) : (
        <div>
          <strong>{meta.to != null ? formatDate(meta.to, 'dateTimeSeconds') : '—'}</strong>{' '}
          {t('heatmap_v2_window_info', {
            count: meta.available_count ?? 0,
            from: meta.from != null ? formatDate(meta.from, 'dateTimeSeconds') : '—',
          })}
        </div>
      )}
    </div>
  );

  const player = mode === 'animation' && frameCount > 1 && (
    <div className="heatmap-v2-player" data-testid="heatmap-v2-player">
      <ButtonGroup size="sm">
        <Button variant="outline-secondary" onClick={() => setFrameIndex(0)} aria-label={t('heatmap_v2_first')}>
          <SkipBackwardFill aria-hidden />
        </Button>
        <Button variant="outline-secondary" onClick={() => setFrameIndex((i) => Math.max(0, i - 1))} aria-label={t('heatmap_v2_previous')}>
          <SkipStartFill aria-hidden />
        </Button>
        <Button
          variant="outline-secondary"
          onClick={() => {
            if (!playing && frameIndex >= frameCount - 1) setFrameIndex(0);
            setPlaying(!playing);
          }}
          aria-label={playing ? t('heatmap_v2_pause') : t('heatmap_v2_play')}
          data-testid="heatmap-v2-play"
        >
          {playing ? <PauseFill aria-hidden /> : <PlayFill aria-hidden />}
        </Button>
        <Button variant="outline-secondary" onClick={() => setFrameIndex((i) => Math.min(frameCount - 1, i + 1))} aria-label={t('heatmap_v2_next')}>
          <SkipEndFill aria-hidden />
        </Button>
      </ButtonGroup>
      <Form.Select
        size="sm"
        className="heatmap-v2-frame-select"
        value={frameIndex}
        onChange={(event) => {
          setPlaying(false);
          setFrameIndex(Number(event.target.value));
        }}
      >
        {frames.map((item, index) => (
          <option key={item.meta.to ?? index} value={index}>
            {`${index + 1}/${frameCount} · ${item.meta.to != null ? formatDate(item.meta.to, 'dateTimeSeconds') : '—'}`}
          </option>
        ))}
      </Form.Select>
    </div>
  );

  const displayOptions: Display[] = surface ? ['potential', 'quality', 'calm', 'gradient'] : ['potential', 'quality', 'calm'];
  const displayControls = (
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
      {display === 'potential' && (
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
      )}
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

  const surfaceControls = surface && (
    <div className="heatmap-v2-group">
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
        {derived.contourNote && <div className="small text-muted">{derived.contourNote}</div>}
      </details>
      <details className="heatmap-v2-details">
        <summary>{t('heatmap_v2_analysis')}</summary>
        <Form.Check id="heatmap-v2-fade" label={t('heatmap_v2_fade')} checked={settings.fade} onChange={(event) => change({ fade: event.target.checked })} />
        <Form.Check id="heatmap-v2-peaks" label={t('heatmap_v2_peaks')} checked={settings.peaks} onChange={(event) => change({ peaks: event.target.checked })} />
        {settings.peaks && shownPeaks.length > 0 && (
          <ol className="heatmap-v2-peaklist">
            {shownPeaks.map((peak, index) => (
              <li key={index}>
                <strong>{`M${index + 1}`}</strong> {peak.value.toFixed(2)} {unit} · x {peak.x.toFixed(2)} m, y {peak.y.toFixed(2)} m
                {peak.edge && ` · ${t('heatmap_v2_peak_edge')}`}
                {range && peak.value > range.max + 1e-8 && ` · ${t('heatmap_v2_peak_above')}`}
              </li>
            ))}
          </ol>
        )}
        <Button size="sm" variant="outline-secondary" onClick={validate} disabled={sites.length < 4 || validation?.running} data-testid="heatmap-v2-validate">
          {validation?.running ? (
            <>
              <Spinner size="sm" animation="border" /> {t('heatmap_v2_cv_running', { done: validation.progress, total: sites.length })}
            </>
          ) : (
            t('heatmap_v2_cv')
          )}
        </Button>
        {validation?.running && (
          <Button size="sm" variant="link" onClick={() => {
            cvSlot.current.cancel();
            setValidation(null);
          }}>
            {t('heatmap_v2_cancel')}
          </Button>
        )}
        {validation?.result && <ValidationResult validation={validation.result} percent={percentDisplay} />}
      </details>
    </div>
  );

  const problemText = problem && t(`heatmap_v2_problem_${problem.code}`, { defaultValue: t('heatmap_v2_problem_failed') });
  const modelError =
    surface && fitted.error ? (fitted.error === 'few' ? t('heatmap_v2_few_points') : fitted.error) : gridError;
  const layers: MapLayers = {
    grid: grid?.grid ?? null,
    gradient: derived.gradient,
    gradientLimit: derived.gradientLimit,
    contours: derived.contours,
    contourColor: settings.contourColor,
    contourWidth: settings.contourWidth,
    // Before the exclusions are known there is no surface (spec 10.1).
    showSurface: settings.showSurface && exclusions != null,
    transparency: settings.transparency,
    fade: settings.fade,
    threshold,
  };
  const legendLines = meta
    ? [
        surface ? t(`heatmap_v2_method_${settings.method}`) : t('heatmap_v2_circles'),
        t('heatmap_v2_points_info', {
          active: rows.filter((row) => !row.excluded && row.metric != null).length,
          excluded: excluded.size,
        }),
        ...(range ? [t('heatmap_v2_range_info', { min: range.min.toFixed(2), max: range.max.toFixed(2) })] : []),
        ...(surface
          ? [
              fitted.field?.limited
                ? t('heatmap_v2_field_limits', {
                    list: (
                      [
                        ['heatmap_v2_field_areas', limits.areas.length],
                        ['heatmap_v2_field_cutouts', limits.cutouts.length],
                        ['heatmap_v2_field_barriers', limits.barriers.length],
                      ] as const
                    )
                      .filter(([, count]) => count > 0)
                      .map(([key, count]) => t(key, { count }))
                      .join(', '),
                  })
                : t('heatmap_v2_field_hull'),
              ...(fitted.field?.notes.empty ? [t('heatmap_v2_field_empty', { count: fitted.field.notes.empty })] : []),
              ...(fitted.field?.notes.fallback ? [t('heatmap_v2_field_fallback', { count: fitted.field.notes.fallback })] : []),
              ...(grid?.notes.incomplete ? [t('heatmap_v2_field_incomplete')] : []),
            ]
          : []),
        ...(grid && Number.isFinite(grid.grid.peak.value)
          ? [t('heatmap_v2_raster_max', { value: grid.grid.peak.value.toFixed(2), x: grid.grid.peak.x.toFixed(2), y: grid.grid.peak.y.toFixed(2) })]
          : []),
        ...(percentDisplay && meta.quality
          ? [t('heatmap_v2_quality_info', { runs: meta.quality.window_runs, minimum: meta.quality.minimum_samples })]
          : []),
      ]
    : [];

  return (
    <div className="heatmap-v2-host">
    <div className="heatmap-v2" data-testid="heatmap-v2">
      <div className="heatmap-v2-main">
        {frameInfo}
        {player}
        {problemText && (
          <Alert variant={problem?.code === 'no_data' ? 'info' : 'warning'} className="heatmap-v2-alert" data-testid="heatmap-v2-problem">
            {problemText}
          </Alert>
        )}
        {modelError && !problem && (
          <Alert variant="warning" className="heatmap-v2-alert" data-testid="heatmap-v2-model-error">
            {modelError}
          </Alert>
        )}
        {loading && !data && !problem && (
          <div className="heatmap-v2-wait">
            <Spinner animation="border" size="sm" /> {t('ui_loading')}
          </div>
        )}
        {data && plan && view && (
          <HeatmapV2Map
            plan={plan}
            drawing={data.drawing}
            rows={rows}
            settings={settings}
            range={range}
            layers={layers}
            view={view}
            onViewChange={setView}
            showPoints={settings.showPoints}
            selected={selected}
            onPointClick={onSensorClick}
            peaks={settings.peaks ? shownPeaks : null}
            valueAt={valueAt}
            unit={unit}
            markers={markers}
            onMarkersChange={setMarkers}
          />
        )}
      </div>
      <div className="heatmap-v2-side">
        {timeControls}
        {displayControls}
        {surfaceControls}
        {data && range && (
          <Legend settings={settings} range={range} gradientLimit={derived.gradientLimit} unit={unit} lines={legendLines} />
        )}
        {(saving || loading) && (
          <div className="small text-muted">
            <Spinner animation="border" size="sm" /> {saving ? t('heatmap_v2_saving') : t('ui_loading')}
          </div>
        )}
      </div>
      {data && meta && (
        <div className="heatmap-v2-table">
          <HeatmapV2Table
            rows={tableRows(rows, threshold, selected)}
            estimates={estimates}
            display={display}
            drawing={data.drawing}
            selected={selected}
            onSelect={onSensorClick}
            onExclude={toggleExclude}
            canExclude={canExclude && exclusions != null}
            valueLabel={meta.value_label}
            unit={meta.value_unit}
            qualityUnit={meta.quality_unit}
            fileName={[
              'heatmap',
              data.location_id,
              display === 'gradient' ? 'potential' : display,
              meta.quantity,
              meta.to != null ? new Date(meta.to).toISOString().slice(0, 19).replace(/[:T]/g, '-') : '',
            ].join('_')}
          />
        </div>
      )}
    </div>
    </div>
  );
};

export default HeatmapV2;
