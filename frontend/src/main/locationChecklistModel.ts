import type { TFunction } from 'i18next';
import { readinessLevel } from '../components/location/locationFlags';
import { wizardPath } from './lageplanWizardAnchors';
import { locationPagePath } from './portalNav';

// Types and pure rules of the readiness checklist (LocationChecklistView.tsx).

type CheckStatus = 'pass' | 'fail' | 'na';

export type ReadinessCheck = {
  key: string;
  group: string;
  weight: number;
  optional: boolean;
  status: CheckStatus;
  values: Record<string, string | number | null>;
};

export type Readiness = {
  location: {
    id: number;
    project_id: number | null;
    name: string | null;
    purgeable: boolean | null;
  };
  score: number;
  level: string;
  checks: ReadinessCheck[];
  at: string;
  /** Fields the check filled from Airtable just now (missing address). */
  airtable_filled?: string[];
  /** "Beheben" of the Airtable check (readiness/airtable): what it took over. */
  airtable?: AirtableLink;
};

/** A field Airtable would change: the value now and Airtable's (the product with its name). */
export type AirtableChange = {
  field: string;
  old: { value: string | number | null; label: string | number | null };
  new: { value: string | number | null; label: string | number | null };
};

export type AirtableLink = {
  status: 'preview' | 'updated' | 'unchanged' | 'not_found';
  changes: AirtableChange[];
  fields: string[];
  /** Confirmed changes not saved: Airtable has another value by now. */
  skipped?: string[];
  project_id: number | null;
};

/** The confirmed changes as the backend takes them: {field: Airtable's value}. */
export const acceptedChanges = (
  changes: AirtableChange[],
  denied: Set<string>,
) =>
  Object.fromEntries(
    changes
      .filter((change) => !denied.has(change.field))
      .map((change) => [change.field, change.new.value]),
  );

export type OverviewRow = {
  id: number;
  project_id: number | null;
  name: string | null;
  city: string | null;
  purgeable: boolean | null;
  score: number | null;
  level: string | null;
  at: string | null;
  failed: string[];
};

export const GROUPS = ['base', 'plan', 'devices', 'points', 'alarming'];
export const LEVELS = ['ready', 'almost', 'progress', 'open'] as const;

type FixLocation = { id: number; project_id?: number | null };

// The portal by project number, the other pages by ?location=<pk>.
const portal =
  (tab: Parameters<typeof locationPagePath>[1]) => (location: FixLocation) =>
    locationPagePath(location, tab);
const wizard =
  (step: Parameters<typeof wizardPath>[1]) =>
  ({ id }: FixLocation) =>
    wizardPath(id, step);

const FIX_PATHS: Record<string, (location: FixLocation) => string> = {
  product: portal('object'),
  address: portal('object'),
  geo: portal('object'),
  threshold: portal('settings'),
  rain_check: portal('settings'),
  objektleitung: portal('settings'),
  users: portal('permissions'),
  alarm_recipient: portal('permissions'),
  notifications_enabled: () => '/device/statistics/',
  devices: ({ id }) => `/device/overview?location=${id}`,
  devices_online: ({ id }) => `/device/overview?location=${id}`,
  sensor_devices: wizard('devices'),
  lageplan: wizard('plans'),
  lageplan_resolution: wizard('plans'),
  measure_points: wizard('points'),
  points_named: wizard('points'),
  lageplan_aligned: wizard('align'),
  lageplan_calibrated: wizard('align'),
  lageplan_cropped: wizard('align'),
  heat_limitation: wizard('heatLimits'),
};

/**
 * Where a check is fixed - the wizard at the step that does it. The
 * Airtable check is fixed in place ("Beheben" loads the project), see
 * AIRTABLE_FIX.
 */
export const fixPath = (key: string, location: FixLocation): string | null =>
  Object.prototype.hasOwnProperty.call(FIX_PATHS, key)
    ? FIX_PATHS[key](location)
    : null;

/** The check whose "Beheben" loads the location's Airtable project right here. */
export const AIRTABLE_FIX = 'airtable';

/** The sensor/device mapping's gaps: uncovered, ambiguous, miscounted. */
const sensorDevicesDetail = (
  t: TFunction,
  values: ReadinessCheck['values'],
) => {
  const parts: string[] = [];
  if (Number(values.uncovered) > 0) {
    parts.push(
      t('readiness_detail_sensor_devices_uncovered', {
        count: Number(values.uncovered),
      }),
    );
  }
  if (Number(values.ambiguous) > 0) {
    parts.push(
      t('readiness_detail_sensor_devices_ambiguous', {
        count: Number(values.ambiguous),
      }),
    );
  }
  if (values.counted != null && values.counted !== values.points) {
    parts.push(
      t('readiness_detail_sensor_devices_count', {
        counted: values.counted,
        points: values.points,
      }),
    );
  }
  return parts.join('; ');
};

/** What is missing - for a failed check. */
export const checkDetail = (t: TFunction, check: ReadinessCheck): string => {
  const values = check.values ?? {};
  if (values.error) {
    return t('readiness_detail_error', { error: values.error });
  }
  const needsPlan =
    ['lageplan_aligned', 'lageplan_calibrated'].includes(check.key) &&
    !values.total;
  if (needsPlan || (check.key === 'lageplan_cropped' && values.span == null)) {
    return t('readiness_detail_needs_plan');
  }
  if (check.key === 'lageplan_resolution') {
    // Low-res legacy plan (helper/plan_resolution.py): upload it again.
    return values.score == null
      ? t('readiness_detail_lageplan')
      : t('readiness_detail_lageplan_resolution', {
          score: values.score,
          grade: t(`readiness_resolution_${values.grade}`),
          long_side: values.long_side,
        });
  }
  if (check.key === 'sensor_devices') {
    return sensorDevicesDetail(t, values);
  }
  return t(`readiness_detail_${check.key}`, values);
};

/** How a check is shown: a failed optional check is a warning, not an error. */
export type Severity = 'pass' | 'fail' | 'warn' | 'na';

export const severityOf = (check: ReadinessCheck): Severity =>
  check.status === 'fail' && check.optional ? 'warn' : check.status;

/**
 * What each check is worth in the score (0-100): its weight among the checks
 * that apply (backend evaluate(): score = passed weights * 100 / total) -
 * "na" checks are left out and worth nothing.
 */
export const checkPoints = (checks: ReadinessCheck[]): Map<string, number> => {
  const total = checks
    .filter((check) => check.status !== 'na')
    .reduce((sum, check) => sum + check.weight, 0);
  return new Map(
    checks.map((check) => [
      check.key,
      check.status === 'na' || !total ? 0 : (check.weight * 100) / total,
    ]),
  );
};

export const pointsFormat = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});

/** The progress bar's colour per readiness level. */
export const PROGRESS_VARIANTS: Record<string, string> = {
  ready: 'success',
  almost: 'info',
  progress: 'warning',
};

/** How many locations are at each level ("never" = not checked yet). */
export const countLevels = (rows: OverviewRow[]) => {
  const counts: Record<string, number> = {
    ready: 0,
    almost: 0,
    progress: 0,
    open: 0,
    never: 0,
  };
  rows.forEach((row) => {
    counts[row.score == null ? 'never' : readinessLevel(row.score)] += 1;
  });
  return counts;
};
