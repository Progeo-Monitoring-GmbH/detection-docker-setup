// The readiness answers of the mocked backend in LocationChecklistView.spec.tsx.
// Functions, so every request gets objects of its own - as from a real backend.
import type { ReadinessCheck } from './LocationChecklistView';

export const check = (
  key: string,
  group: string,
  status: ReadinessCheck['status'],
  values = {},
  optional = false,
) => ({
  key,
  group,
  weight: 2,
  optional,
  status,
  values,
});

// Location 5: not linked to Airtable - "Beheben" loads the project.
export const airtableReadiness = (status: 'pass' | 'fail', extra = {}) => ({
  location: { id: 5, project_id: 5005, name: 'Halle 5', purgeable: null },
  score: status === 'pass' ? 100 : 90,
  level: status === 'pass' ? 'ready' : 'almost',
  at: '2026-11-17T10:00:00Z',
  checks: [check('airtable', 'base', status, {}, true)],
  ...extra,
});

/** The changes Airtable would make - to confirm, nothing saved yet. */
export const airtablePreview = () => ({
  airtable: {
    status: 'preview',
    project_id: 5005,
    fields: [],
    changes: [
      {
        field: 'name',
        old: { value: 'Alt', label: 'Alt' },
        new: { value: 'Halle 5', label: 'Halle 5' },
      },
      {
        field: 'airtable_url',
        old: { value: null, label: null },
        new: {
          value: 'https://airtable.com/rec5',
          label: 'https://airtable.com/rec5',
        },
      },
    ],
  },
});

const readinessOf7 = () => ({
  location: {
    id: 7,
    project_id: 7078,
    name: 'Halle 7',
    purgeable: null,
  },
  score: 64,
  level: 'progress',
  at: '2026-11-17T10:00:00Z',
  airtable_filled: ['plz', 'city'],
  checks: [
    check('address', 'base', 'pass'),
    check('devices_online', 'devices', 'fail', {
      offline: 1,
      total: 2,
      names: 'Keller',
    }),
    check('sensor_devices', 'points', 'fail', {
      uncovered: 2,
      ambiguous: 0,
      counted: 30,
      points: 28,
    }),
    check('points_named', 'points', 'na', {}, true),
    check('lageplan_cropped', 'plan', 'fail', { span: 30 }, true),
  ],
});

const readinessOverview = () => ({
  locations: [
    {
      id: 9,
      project_id: 9001,
      name: 'Leer',
      city: null,
      purgeable: null,
      score: null,
      level: null,
      at: null,
      failed: [],
    },
    {
      id: 7,
      project_id: 7078,
      name: 'Halle 7',
      city: 'Köln',
      purgeable: null,
      score: 64,
      level: 'progress',
      at: '2026-11-17T10:00:00Z',
      failed: ['devices_online', 'sensor_devices'],
    },
    {
      id: 8,
      project_id: 8080,
      name: 'Fertig',
      city: 'Bonn',
      purgeable: null,
      score: 100,
      level: 'ready',
      at: '2026-11-17T10:00:00Z',
      failed: [],
    },
  ],
});

/** The GET answers by URL; other URLs get no answer. */
export const READINESS_ANSWERS: Record<string, () => unknown> = {
  '/v1/location/min/': () => [
    { id: 7, name: 'Halle 7', project_id: 7078, readiness_score: 40 },
  ],
  '/v1/location/7/readiness/': readinessOf7,
  '/v1/location/5/readiness/': () => airtableReadiness('fail'),
  '/v1/location/readiness/': readinessOverview,
};
