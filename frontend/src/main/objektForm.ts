import type { LocationDetail } from './locationTypes';
import { formatRelativeTime } from './dateFormat';

// The Objekt tab's form (LocationObjektTab.tsx) and how saves merge back.

export type ProjectTypeOption = { value: number; label: string };

export type FormState = {
  project_id: string;
  customer_project_nr: string;
  name: string;
  project_type: string;
  address: string;
  plz: string;
  city: string;
  country: string;
  manager: string;
  telefon: string;
  mail: string;
  contact_person: string;
};

// Form fields taken over as text; project_id/project_type are numbers.
const TEXT_FIELDS = [
  'customer_project_nr',
  'name',
  'address',
  'plz',
  'city',
  'country',
  'manager',
  'telefon',
  'mail',
  'contact_person',
] as const;

const numberText = (value: number | null | undefined) =>
  value != null ? String(value) : '';

export const toForm = (location: LocationDetail | null): FormState => {
  const form = {
    project_id: numberText(location?.project_id),
    project_type: numberText(location?.project_type),
  } as FormState;
  for (const field of TEXT_FIELDS) {
    form[field] = location?.[field] ?? '';
  }
  return form;
};

/** ProgeoLocation.customer_project_nr (max_length). */
export const CUSTOMER_PROJECT_NR_MAX_LENGTH = 16;

// Figures the save answer may lack (an older backend, a cached detail):
// keep the loaded ones instead of blanking the tab.
const STAT_FIELDS = [
  'device_count',
  'measurement_count',
  'last_measurement_at',
  'first_measurement_at',
] as const;

/**
 * "Online seit": how long ago the first measurement came in ("vor 3
 * Monaten und 5 Tagen") - `never` without any measurement. The date is the tooltip.
 */
export const onlineSince = (
  firstMeasurementAt: string | null | undefined,
  never: string,
  now: number = Date.now(),
) => (firstMeasurementAt ? formatRelativeTime(firstMeasurementAt, now) : never);

export const mergeSaved = (
  current: LocationDetail,
  saved: Partial<LocationDetail>,
): LocationDetail => {
  const merged = { ...current, ...saved };
  for (const field of STAT_FIELDS) {
    if (saved[field] == null) {
      Object.assign(merged, { [field]: current[field] });
    }
  }
  return merged;
};

/** PATCH /v1/location/<id>/ of the form (the project number has its own endpoint). */
export const locationPatchBody = (form: FormState) => ({
  name: form.name,
  project_type: form.project_type ? Number(form.project_type) : null,
  address: form.address,
  plz: form.plz,
  city: form.city,
  country: form.country,
  manager: form.manager,
  telefon: form.telefon,
  mail: form.mail,
  contact_person: form.contact_person,
});

/** Unsaved address edits - the backend geocodes the saved address only. */
export const isAddressDirty = (
  form: FormState,
  location: LocationDetail | null,
) => {
  const savedAddress = toForm(location);
  return (['address', 'plz', 'city', 'country'] as const).some(
    (field) => form[field] !== savedAddress[field],
  );
};
