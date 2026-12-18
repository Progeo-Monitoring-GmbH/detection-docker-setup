/* Heatmap v2: what the viewer (HeatmapV2.tsx) derives from a frame for the
 * screen - the field fitted on the main thread and its estimates, the
 * gradient and isolines of the raster, the map's layers, the unit, the
 * legend's lines and the table's file name. Pure functions. */
import type { TFunction } from 'i18next';
import { buildField, type Limits } from './heatField';
import type { MapLayers } from './heatmapV2MapCanvas';
import { autoStep, contours, gradientGrid, type Display, type Row, type Segment } from './heatmapV2Model';
import type { Settings } from './heatmapV2Settings';
import type { V2Frame, V2Plan } from './heatmapV2Types';
import type { GridResult } from './interpolationJobs';
import type { Grid, Site, View } from './potentialInterpolation';

type Field = ReturnType<typeof buildField>;
type Meta = V2Frame['meta'];
type Range = { min: number; max: number };

/** The field on the main thread - or why there is none ('few': under three points without areas). */
export const fitField = (
  surface: boolean,
  sites: Site[],
  fit: Parameters<typeof buildField>[1],
  limits: Limits,
): { field: Field | null; error: string | null } => {
  const areas = limits.areas.length > 0;
  if (!surface || (!areas && sites.length < 3) || !sites.length) {
    return { field: null, error: sites.length && surface ? 'few' : null };
  }
  try {
    return { field: buildField(sites, fit, limits), error: null };
  } catch (error) {
    return { field: null, error: error instanceof Error ? error.message : String(error) };
  }
};

/** The field's value at every active row (the table's estimates). */
export const estimatesOf = (field: Field | null, rows: Row[]) => {
  const out = new Map<number, number>();
  if (!field) return out;
  for (const row of rows) {
    if (row.excluded) continue;
    const value = field.evaluate(row.x_m, row.y_m);
    if (value != null) out.set(row.nr, value);
  }
  return out;
};

type Overlays ={ gradient: Float64Array | null; gradientLimit: number; contours: Segment[]; contourNote: string | null };

type OverlayInput = {
  grid: GridResult | null;
  plan: V2Plan | null;
  view: View | null;
  range: Range | null;
  display: Display;
  gradientLimit: number | null;
  isolines: boolean;
  interval: number | 'auto';
  threshold: number | null;
};

/** |∇v| of the raster and the colour's upper limit (the setting, else its maximum). */
const gradientOf = (g: Grid, plan: V2Plan, view: View, limit: number | null) => {
  const cellW = (view.w / g.width) * plan.meters_per_pixel;
  const cellH = (view.h / g.height) * plan.meters_per_pixel;
  const gradient = gradientGrid(g, cellW, cellH);
  let max = 0;
  for (const value of gradient) if (Number.isFinite(value)) max = Math.max(max, value);
  return { gradient, gradientLimit: limit && limit > 0 ? limit : max };
};

/** The raster's isolines - or why there are none. */
const contoursOf = (g: Grid, range: Range, interval: number | 'auto', threshold: number | null, t: TFunction) => {
  const step = interval === 'auto' ? autoStep(range.min, range.max) : interval;
  if (!(range.max > range.min)) return { contourNote: t('heatmap_v2_contours_constant') };
  try {
    return { contours: contours(g, step, threshold) };
  } catch {
    return { contourNote: t('heatmap_v2_contours_too_many') };
  }
};

/** Gradient and isolines of the current raster. */
export const overlaysOf = (input: OverlayInput, t: TFunction): Overlays => {
  const out: Overlays = { gradient: null, gradientLimit: 0, contours: [], contourNote: null };
  const g = input.grid?.grid;
  const { plan, view, range } = input;
  if (!g || !plan || !view || !range) return out;
  return {
    ...out,
    ...(input.display === 'gradient' ? gradientOf(g, plan, view, input.gradientLimit) : {}),
    ...(input.isolines ? contoursOf(g, range, input.interval, input.threshold, t) : {}),
  };
};

/** The map's layers of the raster. */
export const layersOf = (
  settings: Settings,
  grid: GridResult | null,
  overlays: Overlays,
  threshold: number | null,
  exclusionsKnown: boolean,
): MapLayers => ({
  grid: grid?.grid ?? null,
  gradient: overlays.gradient,
  gradientLimit: overlays.gradientLimit,
  contours: overlays.contours,
  contourColor: settings.contourColor,
  contourWidth: settings.contourWidth,
  // Before the exclusions are known there is no surface (spec 10.1).
  showSurface: settings.showSurface && exclusionsKnown,
  transparency: settings.transparency,
  fade: settings.fade,
  threshold,
});

/** Quality and calming are shown in percent. */
export const isPercent = (display: Display) => display === 'quality' || display === 'calm';

/** The unit of what the map shows. */
export const unitOf = (display: Display, meta: Meta | null) => {
  if (isPercent(display)) return '%';
  return display === 'gradient' ? `${meta?.value_unit ?? 'mV'}/m` : (meta?.value_unit ?? 'mV');
};

/** The plan's heat limitations as a list ("2 areas, 1 cut-out"). */
const limitList = (t: TFunction, limits: Limits) =>
  (
    [
      ['heatmap_v2_field_areas', limits.areas.length],
      ['heatmap_v2_field_cutouts', limits.cutouts.length],
      ['heatmap_v2_field_barriers', limits.barriers.length],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([key, count]) => t(key, { count }))
    .join(', ');

/** What the surface is bounded by and what its field had to leave out or fall back on. */
const fieldLines = (t: TFunction, field: Field | null, limits: Limits, grid: GridResult | null) => [
  field?.limited ? t('heatmap_v2_field_limits', { list: limitList(t, limits) }) : t('heatmap_v2_field_hull'),
  ...(field?.notes.empty ? [t('heatmap_v2_field_empty', { count: field.notes.empty })] : []),
  ...(field?.notes.fallback ? [t('heatmap_v2_field_fallback', { count: field.notes.fallback })] : []),
  ...(grid?.notes.incomplete ? [t('heatmap_v2_field_incomplete')] : []),
];

type LegendInput = {
  meta: Meta | null;
  surface: boolean;
  settings: Settings;
  rows: Row[];
  excluded: number;
  range: Range | null;
  field: Field | null;
  limits: Limits;
  grid: GridResult | null;
};

/** The legend's lines: the method, the points, the range, the field, the raster's maximum and the quality window. */
export const legendLinesOf = (t: TFunction, input: LegendInput): string[] => {
  const { meta, surface, range, grid } = input;
  if (!meta) return [];
  return [
    surface ? t(`heatmap_v2_method_${input.settings.method}`) : t('heatmap_v2_circles'),
    t('heatmap_v2_points_info', {
      active: input.rows.filter((row) => !row.excluded && row.metric != null).length,
      excluded: input.excluded,
    }),
    ...(range ? [t('heatmap_v2_range_info', { min: range.min.toFixed(2), max: range.max.toFixed(2) })] : []),
    ...(surface ? fieldLines(t, input.field, input.limits, grid) : []),
    ...(grid && Number.isFinite(grid.grid.peak.value)
      ? [t('heatmap_v2_raster_max', { value: grid.grid.peak.value.toFixed(2), x: grid.grid.peak.x.toFixed(2), y: grid.grid.peak.y.toFixed(2) })]
      : []),
    ...(isPercent(input.settings.display) && meta.quality
      ? [t('heatmap_v2_quality_info', { runs: meta.quality.window_runs, minimum: meta.quality.minimum_samples })]
      : []),
  ];
};

/** The CSV's file name: location, display, quantity and the frame's time. */
export const tableFileName = (locationId: number, display: Display, meta: Meta) =>
  [
    'heatmap',
    locationId,
    display === 'gradient' ? 'potential' : display,
    meta.quantity,
    meta.to != null ? new Date(meta.to).toISOString().slice(0, 19).replace(/[:T]/g, '-') : '',
  ].join('_');

/** The excluded points with `nr` added or removed, ascending. */
export const withExclusion = (excluded: ReadonlySet<number>, nr: number, exclude: boolean) => {
  const next = new Set(excluded);
  if (exclude) next.add(nr);
  else next.delete(nr);
  return [...next].sort((a, b) => a - b);
};
