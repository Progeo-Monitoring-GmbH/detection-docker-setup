/**
 * The data of LageplanKlemmliste (Lageplan wizard, step 7): the location's
 * MEA documents from Airtable, the Klemmlisten read by the cad_factory and
 * klemmliste/apply's preview - with the pure helpers that read them.
 */

/** A document of the location's Airtable project (helper/airtable_documents.py). */
export type MeaDocument = {
  id: string;
  name: string;
  /** "klemmliste": named like one (Klemmliste*, Pin_Assignment*, ...); "pdf": any other PDF - readable too. */
  kind: 'dwg' | 'router' | 'klemmliste' | 'pdf';
  /** Its Dokumententyp: "mea" MEA-Dokumente, "drawings" Zeichnungen (Verlegplan). */
  group?: 'mea' | 'drawings';
  size: number | null;
  type: string | null;
  created: string | null;
  /** Last change of the record's name / type in Airtable ("Name/Typ geändert") - null until it was changed. */
  modified?: string | null;
};

/** A row the cad_factory read from the Klemmliste (docker/cad_factory/klemmliste.py). */
export type KlemmlisteRow = {
  sensor: string;
  mux: number;
  pin: number;
  position: number;
  page: number;
  /** The measuring unit (controller) of the row - one list for several devices; MUX counts from 1 per unit. */
  unit?: string | null;
};

/** Per measuring unit: its device and the sensor count check (klemmliste_names._unit_summary). */
export type UnitSummary = {
  unit: string;
  rows: number;
  device_id: number | null;
  device_label: string | null;
  first_sensor_order: number | null;
  last_sensor_order?: number | null;
  /** The device's own sensor count (ProgeoDevice.sensor_count), null if unknown. */
  sensor_count: number | null;
  count_matches: boolean | null;
};

type PreviewEntry = {
  position: number;
  mux: number | null;
  pin: number | null;
  /** The sensor number after applying (the input). */
  sensor_order: number;
  /** A move / conflict: the point's number now (its plan label). */
  from_order?: number;
  unit?: string | null;
  new: string;
  old?: string | null;
  points?: number;
};

/** How the list is applied: renumber / name the points, or map the inputs onto them (from now on). */
export type Strategy = 'points' | 'map';

/** Strategy "map": a device's inputs onto the points (helper/klemmliste_names.preview_map). */
export type MappingPreview = {
  unit: string | null;
  device_id: number;
  device_label: string;
  positions: {
    position: number;
    mux: number | null;
    pin: number | null;
    sensor: string;
    sensor_order: number;
    formula: number;
    current: number | null;
  }[];
  /** Inputs whose sensor differs from first sensor + input - 1. */
  remapped: number;
  /** Inputs whose sensor differs from what is valid now. */
  changed: number;
  unmapped_inputs: number[];
  /** Inputs set by hand in step 8 that the list replaces. */
  manual_replaced: { position: number; klemmliste: number | null; manual: number | null }[];
};

/** What applying changes on a device: [now, new] first sensor number and sensor count. */
type DeviceUpdate = {
  unit: string;
  device_id: number;
  device_label: string;
  first_sensor_order: [number, number];
  sensor_count: [number | null, number];
};

/** klemmliste/apply's answer (helper/klemmliste_names.py). */
export type Preview = {
  strategy?: Strategy;
  /** "map" once the location has measurements - renumbering would change what they meant. */
  suggested_strategy?: Strategy;
  mappings?: MappingPreview[];
  /** "renumber": the points are numbered by their plan label and move to their input. */
  mode?: 'name' | 'renumber' | 'map';
  moves?: PreviewEntry[];
  conflicts?: { position: number; mux?: number | null; pin?: number | null; sensor: string;
    sensor_order: number; from_order: number; unit?: string | null }[];
  changes: PreviewEntry[];
  unchanged: PreviewEntry[];
  missing: { position: number; mux?: number | null; pin?: number | null; sensor: string; sensor_order: number;
    unit?: string | null }[];
  /** A list for several controllers: its measuring units and their devices. */
  units?: UnitSummary[];
  unit_warnings?: string[];
  /** Rows of a unit without device - left out. */
  unassigned?: number;
  /** What applying changes on the devices. */
  device_updates?: DeviceUpdate[];
  /** Renumbering: devices with a sensor mapping (step 8) - applying puts them back on the formula. */
  mapping_resets?: { device_id: number; device_label: string }[];
  /** The list's sensors - compared with the location's measure points (point_orders.count). */
  rows_total?: number;
  without_name: number[];
  /** The location's measure points: how many, lowest and highest sensor number. */
  point_orders?: { count: number; min: number | null; max: number | null };
  /** Missing rows whose sensor name ends in an existing point's number ("D_124" - point 124). */
  named_like_points?: number;
  /** An MPLE list: each sensor ("149-7") is the point the Auto-Repair named so. */
  mple_names?: boolean;
  /** Points named right already but on another device - applying puts them on their unit's device. */
  device_assignments?: { sensor_order: number; device_id: number; points: number }[];
  /** The Klemmlisten applied together (klemmliste_names.merge_lists) - several: one measuring unit each. */
  lists?: { label: string; source_name: string; rows: number }[];
  updated?: number;
  devices_assigned?: number;
};

/** A finished Klemmliste job: its rows, read by the cad_factory. */
export type KlemmlisteJob = { id: string; name: string; rows: KlemmlisteRow[]; warnings: string[] };

export type Device = { id: number; label: string; first_sensor_order?: number | null };

/** Measuring units: the device picked per unit (none: the backend's order - first sensor numbers). */
export type UnitDevices = Record<string, number | null>;

export const STATUS_URL = '/v1/status/measure_points';

export const KIND_LABEL: Record<MeaDocument['kind'], string> = {
  dwg: 'CAD plan',
  router: 'Router data',
  klemmliste: 'Klemmliste',
  pdf: 'PDF',
};

/** The document groups (Dokumententyp in Airtable), in the backend's order. */
export const GROUPS: { group: NonNullable<MeaDocument['group']>; label: string }[] = [
  { group: 'mea', label: 'MEA-Dokumente' },
  { group: 'drawings', label: 'Zeichnungen (Verlegplan)' },
];

export const groupOf = (document: MeaDocument) => document.group ?? 'mea';

/** The sensor names of any MEA PDF can be read - a Klemmliste isn't always named so;
 * of the drawings only one named like a Klemmliste (a Verlegplan PDF is none). */
export const readable = (document: MeaDocument) =>
  document.kind === 'klemmliste' || (document.kind === 'pdf' && groupOf(document) === 'mea');

export const formatSize = (size: number | null) => {
  if (size == null) {
    return '';
  }
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
};

/** One line of the preview: what happens to a Klemmliste position. */
export type PreviewLine = PreviewEntry & {
  state: 'move' | 'change' | 'same' | 'missing' | 'conflict';
  /** lineKey - the row key of the preview table. */
  key: string;
};

const countOf = (list: unknown[] | undefined) => list?.length ?? 0;

/** What applying writes: the device updates, the moves, the name changes and the points' devices. */
export const pendingCount = (preview: Preview | null) =>
  preview
    ? countOf(preview.device_updates) +
      countOf(preview.moves) +
      preview.changes.length +
      countOf(preview.device_assignments) +
      (preview.mappings ?? []).reduce((sum, mapping) => sum + mapping.changed, 0)
    : 0;

/** The finished jobs with `finished` added - a list read again replaces the one of its name. */
export const withJob = (jobs: KlemmlisteJob[], finished: KlemmlisteJob) => [
  ...jobs.filter((job) => job.name !== finished.name && job.id !== finished.id),
  finished,
];

export const previewLines = (preview: Preview): PreviewLine[] =>
  [
    ...(preview.moves ?? []).map((entry) => ({ ...entry, state: 'move' as const })),
    ...(preview.conflicts ?? []).map((entry) => ({
      ...entry,
      mux: entry.mux ?? null,
      pin: entry.pin ?? null,
      new: entry.sensor,
      state: 'conflict' as const,
    })),
    ...preview.changes.map((entry) => ({ ...entry, state: 'change' as const })),
    ...preview.unchanged.map((entry) => ({ ...entry, state: 'same' as const })),
    ...preview.missing.map((entry) => ({
      ...entry,
      mux: entry.mux ?? null,
      pin: entry.pin ?? null,
      new: entry.sensor,
      state: 'missing' as const,
    })),
  // In the list's order: by unit (as they come), then by position.
  ].sort((a, b) => {
    const units = (preview.units ?? []).map((unit) => unit.unit);
    const unitOrder = (line: { unit?: string | null }) => (line.unit ? units.indexOf(line.unit) : -1);
    return unitOrder(a) - unitOrder(b) || a.position - b.position;
  }).map((line) => ({ ...line, key: lineKey(line) }));

/** The key of a preview line: positions repeat in every unit. */
export const lineKey = (line: { unit?: string | null; position: number }) =>
  line.unit ? `${line.unit}-${line.position}` : String(line.position);

/** A preview line's measure point: its number (a move: from -> to). */
export const lineMeasurePoint = (line: PreviewLine) => {
  if (line.state === 'missing') {
    return line.sensor_order == null ? 'no point of that name' : `#${line.sensor_order} – none`;
  }
  if (line.state === 'move' || line.state === 'conflict') {
    return `#${line.from_order} → #${line.sensor_order}`;
  }
  return `#${line.sensor_order}`;
};

/** The preview after applying: what it moved, mapped and named is now as the list says. */
export const appliedPreview = (result: Preview): Preview => {
  const done = [...(result.moves ?? []), ...result.changes].map((entry) => ({ ...entry, from_order: undefined }));
  return {
    ...result,
    mode: result.strategy === 'map' ? 'map' : 'name',
    moves: [],
    changes: [],
    device_updates: [],
    device_assignments: [],
    mappings: (result.mappings ?? []).map((mapping) => ({ ...mapping, changed: 0 })),
    unchanged: [...result.unchanged, ...done],
  };
};

/** The message after applying: how many inputs were mapped / points named. */
export const appliedMessage = (result: Preview) => {
  const assigned = result.devices_assigned ? `, ${result.devices_assigned} put on their device` : '';
  const updated = result.updated ?? 0;
  if (result.strategy === 'map') {
    const mapped = (result.mappings ?? []).reduce((sum, mapping) => sum + mapping.positions.length, 0);
    return `${mapped} input(s) mapped from now on, ${updated} measure point(s) named${assigned}`;
  }
  const source = countOf(result.lists) > 1 ? `the ${result.lists?.length} Klemmlisten` : 'the Klemmliste';
  return `${updated} measure point(s) ${result.moves?.length ? 'renumbered and ' : ''}named from ${source}${assigned}`;
};

/** The Klemmliste jobs klemmliste/ started (one per document; an old answer: one job). */
export const startedJobs = (
  data: { jobs?: unknown; job_id?: unknown } | undefined,
  chosen: MeaDocument[],
): { job_id: string; source_name: string }[] =>
  Array.isArray(data?.jobs)
    ? (data.jobs as { job_id: string; source_name: string }[])
    : [{ job_id: String(data?.job_id), source_name: chosen[0]?.name ?? 'Klemmliste' }];

/** What applying changes on a device: its first sensor number and / or sensor count. */
export const deviceUpdateText = (update: DeviceUpdate) => {
  const [firstNow, firstNew] = update.first_sensor_order;
  const [countNow, countNew] = update.sensor_count;
  return [
    firstNow !== firstNew ? `first sensor ${firstNow} → ${firstNew}` : null,
    countNow !== countNew ? `sensor count ${countNow ?? '–'} → ${countNew}` : null,
  ]
    .filter(Boolean)
    .join(', ');
};

/** How the measuring units of the lists go onto the devices. */
export const unitsNote = (preview: Preview) =>
  countOf(preview.lists) > 1
    ? `${preview.lists?.length} Klemmlisten, one measuring unit each - each counts its MUX cards ` +
      'from 1 and goes to one device: in the order of the lists onto the devices in the order of ' +
      'their first sensor number. Check the devices and the sensor counts.'
    : `One list for ${preview.units?.length} measuring units - each counts its MUX cards from 1 and ` +
      'goes to one device (in the order of their first sensor number). Check the order and the ' +
      'sensor counts.';

/** Why positions have no measure point: the location's numbers (and a hint at label-numbered points). */
export const mismatchText = (preview: Preview & { point_orders: NonNullable<Preview['point_orders']> }) => {
  const orders = preview.point_orders;
  const numbers =
    orders.count === 0
      ? 'The location has no measure points yet - import or place them first.'
      : `The location's ${orders.count} measure point(s) are numbered ${orders.min}–${orders.max}.`;
  const named =
    (preview.named_like_points ?? 0) > 0
      ? ` ${preview.named_like_points} sensor name(s) end in the number of an existing point ` +
        '(e.g. D_124 and point 124): the points are numbered by their plan label, not by MUX/PIN.'
      : '';
  return `${preview.missing.length} position(s) have no measure point with that sensor number. ${numbers}${named}`;
};
