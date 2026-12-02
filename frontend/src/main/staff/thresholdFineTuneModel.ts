import type { TFunction } from 'i18next';

/** Pure model of the threshold fine-tune page (ThresholdFineTuneView). */

export const FTT_URL = '/v1/threshold-fine-tune/';

/** The endpoint of one findings file (apply/remove are below it). */
export const findingsUrl = (file: string) =>
  `${FTT_URL}${encodeURIComponent(file)}/`;

type Action =
  'lower' | 'raise' | 'keep' | 'review' | 'no_data' | 'skipped_active_alarm';
export const ACTIONS: Action[] = [
  'lower',
  'raise',
  'review',
  'keep',
  'skipped_active_alarm',
  'no_data',
];

/** One location of a findings file (helper/threshold_fine_tune.py, read_file). */
export type FineTuneEntry = {
  key: string;
  location_id: number;
  project_id: number | null;
  name: string | null;
  current_threshold: number;
  /** The location's threshold now (null: the location is gone). */
  live_threshold: number | null;
  max_value: number | null;
  max_at: {
    value: number;
    sensor_order: number;
    device_id: number;
    at: string;
  } | null;
  action: Action;
  proposed: number | null;
  change_percent: number | null;
  measurements: number;
  excluded_sensors: number[];
  active_alarms: number;
  warnings: string[];
  /** Set once the staff page applied a threshold from this file. */
  applied?: { at: string; by: string | null; old: number; new: number };
  scan_proposal?: {
    action: Action;
    proposed: number | null;
    change_percent: number | null;
  };
};

export type Findings = {
  file: string;
  created_at: string;
  params: {
    days: number;
    buffer_percent: number;
    minimum: number;
    max_raise_percent: number;
    step_minutes: number | null;
    projects: number[] | null;
  };
  summary: Partial<Record<Action, number>>;
  locations: FineTuneEntry[];
  /** Why the file can no longer be applied (too old), else null. */
  stale: string | null;
};

export type FileInfo = {
  file: string;
  created_at: string;
  locations: number;
  applied: number;
};
export type ApplyResult = {
  applied: Array<{
    name: string | null;
    project_id: number | null;
    old: number;
    new: number;
  }>;
  skipped: Array<{ key: string; name: string | null; reason: string }>;
};
export type Filter = 'all' | 'applied' | Action;
/** A picked threshold that differs from the location's one. */
export type Change = { entry: FineTuneEntry; value: number };

/** The scan's safety buffer in percent (25 until findings are loaded). */
export const bufferOf = (findings: Findings | null) =>
  findings?.params.buffer_percent ?? 25;

/** The action shown: a re-scan's proposal wins over the file's. */
export const entryAction = (entry: FineTuneEntry) =>
  entry.scan_proposal?.action ?? entry.action;

/** The threshold the location should have now: the scanned one, or the one applied from this file. */
export const expectedThreshold = (entry: FineTuneEntry) =>
  entry.applied?.new ?? entry.current_threshold;

/** Where the slider starts: the proposal, else the threshold now. */
export const initialThreshold = (entry: FineTuneEntry) =>
  entry.proposed ?? expectedThreshold(entry);

/** The picked threshold of `entry`, else where its slider starts. */
export const chosenOf = (
  chosen: Record<string, number>,
  entry: FineTuneEntry,
) => chosen[entry.key] ?? initialThreshold(entry);

/** Safety margin of `threshold` above the true maximum, in percent (null: no data). */
export const safetyMargin = (threshold: number, maximum: number | null) =>
  maximum == null || maximum <= 0
    ? null
    : ((threshold - maximum) / maximum) * 100;

type Range = { min: number; max: number };

/** The slider's range: wide enough for the maximum, the threshold now and the proposal. */
export const sliderRange = (entry: FineTuneEntry): Range => {
  const values = [
    entry.max_value,
    entry.current_threshold,
    entry.proposed,
    entry.applied?.new,
  ].filter((value): value is number => value != null && value > 0);
  return {
    min: Math.max(1, Math.floor(Math.min(...values) * 0.5)),
    max: Math.max(10, Math.ceil(Math.max(...values) * 1.6)),
  };
};

/** `value` limited to the slider's range. */
export const clampToRange = (value: number, range: Range) =>
  Math.min(range.max, Math.max(range.min, value));

/** Where `value` sits on the slider of `range`, 0..1. */
export const sliderPosition = (value: number, range: Range) =>
  (clampToRange(value, range) - range.min) / (range.max - range.min);

/**
 * Where the zones on the track end (0..1): below the maximum the location
 * would alarm; up to the buffer above it is the safety margin.
 */
export const sliderZones = (
  entry: FineTuneEntry,
  range: Range,
  buffer: number,
) =>
  entry.max_value == null
    ? { unsafeEnd: 0, bufferEnd: 0 }
    : {
        unsafeEnd: sliderPosition(entry.max_value, range),
        bufferEnd: sliderPosition(entry.max_value * (1 + buffer / 100), range),
      };

/** Labels nearer than this (part of the track) share no row. */
const LABEL_GAP = 0.1;

export type SliderMark = {
  kind: 'max' | 'current' | 'proposed';
  value: number;
  position: number;
  row: 0 | 1;
};

/** The column header (i18n key) of each mark - also its tooltip label. */
export const MARK_LABEL: Record<SliderMark['kind'], string> = {
  max: 'ftt_col_max',
  current: 'ftt_col_current',
  proposed: 'ftt_col_proposed',
};

/**
 * The marks on a location's slider: the true maximum (red), the threshold
 * it has now (orange) and the proposal (green), left to right. A label too
 * near the one before it moves to a second row.
 */
export const sliderMarks = (
  entry: FineTuneEntry,
  range: Range,
): SliderMark[] => {
  const marks = (
    [
      ['max', entry.max_value],
      ['current', expectedThreshold(entry)],
      ['proposed', entry.proposed],
    ] as const
  )
    .filter(
      (mark): mark is readonly [SliderMark['kind'], number] =>
        mark[1] != null && mark[1] > 0,
    )
    .map(([kind, value]) => ({
      kind,
      value,
      position: sliderPosition(value, range),
      row: 0 as 0 | 1,
    }))
    .sort((a, b) => a.position - b.position);
  let last = -1;
  marks.forEach((mark) => {
    mark.row = last >= 0 && mark.position - last < LABEL_GAP ? 1 : 0;
    if (mark.row === 0) {
      last = mark.position;
    }
  });
  return marks;
};

/** A typed threshold as a whole number, null when it is no valid one (below 1). */
export const parseThreshold = (raw: string) => {
  const next = Math.round(Number(raw));
  return Number.isFinite(next) && next >= 1 ? next : null;
};

/** "danger" below the maximum, "warn" below the scan's buffer, else "ok". */
export const marginLevel = (margin: number | null, bufferPercent: number) =>
  margin == null
    ? 'none'
    : margin < 0
      ? 'danger'
      : margin < bufferPercent
        ? 'warn'
        : 'ok';

export const formatMargin = (margin: number | null) =>
  margin == null
    ? '–'
    : `${margin >= 0 ? '+' : ''}${margin.toFixed(margin > -10 && margin < 10 ? 1 : 0)} %`;

/** How many entries each filter shows ("all", "applied" and per action). */
export const countEntries = (entries: FineTuneEntry[]) => {
  const result: Record<string, number> = { all: entries.length, applied: 0 };
  entries.forEach((entry) => {
    const action = entryAction(entry);
    result[action] = (result[action] ?? 0) + 1;
    if (entry.applied) {
      result.applied += 1;
    }
  });
  return result;
};

export const filterEntries = (entries: FineTuneEntry[], filter: Filter) => {
  if (filter === 'all') {
    return entries;
  }
  return filter === 'applied'
    ? entries.filter((entry) => entry.applied)
    : entries.filter((entry) => entryAction(entry) === filter);
};

/** The filter options: all, each action that occurs, applied (if any). */
export const filterOptions = (t: TFunction, counts: Record<string, number>) => [
  { value: 'all', label: t('ftt_filter_all', { count: counts.all }) },
  ...ACTIONS.filter((action) => counts[action]).map((action) => ({
    value: action,
    label: `${t(`ftt_action_${action}`)} (${counts[action]})`,
  })),
  ...(counts.applied
    ? [{ value: 'applied', label: `${t('ftt_applied')} (${counts.applied})` }]
    : []),
];

/** The selected entries whose picked threshold differs from the one they have. */
export const pendingChanges = (
  selectedEntries: FineTuneEntry[],
  chosen: Record<string, number>,
): Change[] =>
  selectedEntries
    .map((entry) => ({ entry, value: chosenOf(chosen, entry) }))
    .filter(({ entry, value }) => value !== expectedThreshold(entry));

/** The picked file while the list still has it, else the newest one. */
export const pickFile = (current: string, list: FileInfo[]) =>
  current && list.some((item) => item.file === current)
    ? current
    : (list[0]?.file ?? '');

/** The body of an apply request: the new threshold per entry key. */
export const thresholdsOf = (changes: Change[]) =>
  Object.fromEntries(changes.map(({ entry, value }) => [entry.key, value]));

/** The answer of an apply request (missing lists as empty). */
export const applyResultOf = (data: Record<string, unknown>): ApplyResult => ({
  applied: (data.applied ?? []) as ApplyResult['applied'],
  skipped: (data.skipped ?? []) as ApplyResult['skipped'],
});
