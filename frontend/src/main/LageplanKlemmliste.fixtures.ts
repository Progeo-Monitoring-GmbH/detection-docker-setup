// Airtable documents, Klemmliste rows and the apply previews of LageplanKlemmliste.spec.tsx.

export const DOCUMENTS = [
  { id: 'recDwg', name: 'FCX_403018_B.dwg', kind: 'dwg', size: 214853, type: null,
    created: '2026-10-01T08:00:00.000Z', modified: '2026-11-18T14:30:00.000Z' },
  { id: 'recRouter', name: 'Router_Daten.txt', kind: 'router', size: 201, type: null,
    created: '2026-10-01T08:00:00.000Z', modified: null },
  { id: 'recKlemm', name: 'Klemmliste_dm_Gebrüder_Weiss.pdf', kind: 'klemmliste', size: 206334, type: null, created: null },
  { id: 'recModel', name: 'MEA-Modell.pdf', kind: 'pdf', size: 5000, type: null, created: null },
  { id: 'recLayoutDwg', name: 'Verlegeplan.dwg', kind: 'dwg', group: 'drawings', size: 9000, type: null, created: null },
  { id: 'recLayoutPdf', name: 'Verlegeplan.pdf', kind: 'pdf', group: 'drawings', size: 9000, type: null, created: null },
];
export const PROJECT_URL = 'https://airtable.com/appX/tblY/recProject';
export const ROWS = [
  { sensor: 'D_124', mux: 1, pin: 1, position: 1, page: 1 },
  { sensor: 'D_123', mux: 1, pin: 2, position: 2, page: 1 },
  { sensor: 'D_104', mux: 2, pin: 1, position: 17, page: 1 },
];
export const PREVIEW = {
  changes: [{ position: 1, mux: 1, pin: 1, sensor_order: 1, new: 'D_124', old: 'dm 1', points: 2 }],
  unchanged: [{ position: 2, mux: 1, pin: 2, sensor_order: 2, new: 'D_123', old: 'D_123', points: 1 }],
  missing: [{ position: 17, mux: 2, pin: 1, sensor: 'D_104', sensor_order: 17 }],
  without_name: [3],
  point_orders: { count: 3, min: 1, max: 104 },
  named_like_points: 1,
};

// Three Klemmlisten of one project, one per measuring unit (MEA 1-3).
export const MEA_DOCS = [1, 2, 3].map((n) => ({
  id: `recMea${n}`, name: `Klemmliste_MEA${n}_7011.pdf`, kind: 'klemmliste', size: 70000, type: null, created: null,
}));
// An older planning of the same sensors - not ticked, not read.
export const OLD_LIST = { id: 'recMx', name: 'Klemmliste_mx_alt.pdf', kind: 'klemmliste', size: 70000, type: null,
  created: null };
export const MEA_UNITS = [1, 2, 3].map((n) => ({
  unit: `MEA ${n}`, rows: 2, device_id: 10 + n, device_label: `smartex mx (#${10 + n})`,
  first_sensor_order: 2 * n - 1, last_sensor_order: 2 * n, sensor_count: 2, count_matches: true,
}));
export const MEA_LISTS = [1, 2, 3].map((n) => ({ label: `MEA ${n}`, source_name: `Klemmliste_MEA${n}_7011.pdf`, rows: 2 }));

// The suggested sensor mapping of a location with measurements.
export const MAPPING = {
  ...PREVIEW,
  strategy: 'map',
  mode: 'map',
  suggested_strategy: 'map',
  mappings: [{
    unit: null, device_id: 8, device_label: 'smartex dm (#8)', remapped: 1, changed: 1,
    positions: [
      { position: 1, mux: 1, pin: 1, sensor: 'D_1', sensor_order: 1, formula: 1, current: 1 },
      { position: 3, mux: 1, pin: 3, sensor: 'D_2', sensor_order: 2, formula: 3, current: 3 },
    ],
    unmapped_inputs: [2],
    manual_replaced: [{ position: 4, klemmliste: 3, manual: null }],
  }],
};

export const RENUMBER = {
  mode: 'renumber',
  moves: [
    { position: 1, mux: 1, pin: 1, from_order: 124, sensor_order: 1, new: 'D_124', old: 'dm 124', points: 1 },
    { position: 2, mux: 1, pin: 2, from_order: 123, sensor_order: 2, new: 'D_123', old: null, points: 1 },
  ],
  conflicts: [{ position: 17, mux: 2, pin: 1, sensor: 'D_104', from_order: 104, sensor_order: 17 }],
  changes: [],
  unchanged: [],
  missing: [],
  without_name: [],
  point_orders: { count: 4, min: 17, max: 124 },
  named_like_points: 3,
};

export const MPLE = {
  mode: 'renumber',
  strategy: 'points',
  mple_names: true,
  moves: [{ position: 1, mux: 1, pin: 1, from_order: 3, sensor_order: 1, new: '2-1', old: null, points: 1 }],
  conflicts: [],
  changes: [],
  unchanged: [],
  missing: [],
  without_name: [],
  point_orders: { count: 3, min: 1, max: 3 },
  named_like_points: 0,
};

export const UNITS = {
  mode: 'name',
  moves: [],
  conflicts: [],
  changes: [
    { position: 1, mux: 1, pin: 1, sensor_order: 1, new: '1', old: null, points: 1, unit: 'Area A' },
    { position: 1, mux: 1, pin: 1, sensor_order: 201, new: '107', old: null, points: 1, unit: 'Area B' },
  ],
  unchanged: [],
  missing: [],
  without_name: [],
  units: [
    { unit: 'Area A', rows: 105, device_id: 5, device_label: 'Controller A', first_sensor_order: 1,
      last_sensor_order: 105, sensor_count: 105, count_matches: true },
    { unit: 'Area B', rows: 82, device_id: 6, device_label: 'Controller B', first_sensor_order: 201,
      last_sensor_order: 282, sensor_count: 80, count_matches: false },
  ],
  unit_warnings: ['Area B: 82 sensor(s) in the list, Controller B measures 80'],
  unassigned: 0,
  device_updates: [{ unit: 'Area B', device_id: 6, device_label: 'Controller B',
    first_sensor_order: [1, 106], sensor_count: [80, 80] }],
  rows_total: 187,
  point_orders: { count: 187, min: 1, max: 283 },
};
