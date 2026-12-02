import type { FactorySensorInput } from './factorySensors';

/** The create dialog's tabs: one sensor in a form, or many as CSV. */
export type Mode = 'single' | 'csv';

/** The create dialog's single-sensor form. */
const FIELDS = [
  'projekt',
  'sensor',
  'band',
  'tag_uid',
  'r_werk_ohm',
  'gemessen_am',
] as const;
export type Field = (typeof FIELDS)[number];
export type Draft = Record<Field, string>;

export const EMPTY: Draft = {
  projekt: '',
  sensor: '',
  band: '',
  tag_uid: '',
  r_werk_ohm: '',
  gemessen_am: '',
};

/** The form as the POST body's row: empty -> null, R_Werk a number where it is one. */
export const draftRow = (draft: Draft): FactorySensorInput => {
  const ohm = draft.r_werk_ohm.trim();
  // datetime-local: local time without a zone - sent as UTC.
  const measured = draft.gemessen_am ? new Date(draft.gemessen_am) : null;
  return {
    projekt: draft.projekt.trim(),
    sensor: draft.sensor.trim(),
    band: draft.band.trim() || null,
    tag_uid: draft.tag_uid.trim() || null,
    r_werk_ohm: /^\d+$/.test(ohm) ? Number(ohm) : ohm,
    gemessen_am:
      measured && !Number.isNaN(measured.getTime())
        ? measured.toISOString()
        : null,
  };
};

/** Project, sensor and R_Werk - what one sensor needs at least. */
export const draftComplete = (draft: Draft) =>
  !!(draft.projekt.trim() && draft.sensor.trim() && draft.r_werk_ohm.trim());
