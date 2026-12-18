/** Where an input's sensor number comes from (helper/sensor_mapping.py effective). */
type InputSource = 'formula' | 'manual' | 'klemmliste' | 'merge' | 'mapped';

export type MappingInput = { position: number; sensor_order: number | null; source: InputSource };

/** GET/POST /v1/status/measure_points/sensor_mapping/. */
export type SensorMappingAnswer = {
  device_id: number;
  first_sensor_order: number | null;
  sensor_count: number | null;
  inputs: MappingInput[];
  versions: {
    id: number;
    valid_from: string;
    origin: 'klemmliste' | 'manual' | 'formula' | 'merge';
    source_name: string;
    mapped: boolean;
    inputs: number;
    manual: number[];
  }[];
};

export type MappingVersion = SensorMappingAnswer['versions'][number];

/** Edited inputs: their new number as typed ('' = no sensor). */
export type MappingDraft = Record<number, string>;

export const SOURCE_LABEL: Record<InputSource, string> = {
  formula: 'formula',
  manual: 'by hand',
  klemmliste: 'Klemmliste',
  merge: 'merge',
  mapped: 'mapped',
};

/** The source badge's colour: the formula plain, by hand a warning, the rest info. */
export const SOURCE_BADGE: Record<InputSource, string> = {
  formula: 'light',
  manual: 'warning',
  klemmliste: 'info',
  merge: 'info',
  mapped: 'info',
};

export const ORIGIN_LABEL: Record<MappingVersion['origin'], string> = {
  klemmliste: 'Klemmliste',
  manual: 'by hand',
  formula: 'back to the formula',
  merge: 'merge',
};

/** The answer with its lists always present (an unexpected answer shows as empty). */
export const asAnswer = (data: unknown): SensorMappingAnswer | null => {
  if (!data || typeof data !== 'object') {
    return null;
  }
  const answer = data as Partial<SensorMappingAnswer>;
  return {
    device_id: answer.device_id ?? 0,
    first_sensor_order: answer.first_sensor_order ?? null,
    sensor_count: answer.sensor_count ?? null,
    inputs: Array.isArray(answer.inputs) ? answer.inputs : [],
    versions: Array.isArray(answer.versions) ? answer.versions : [],
  };
};

/** The typed numbers that differ from the inputs' sensors: position -> sensor (null: none). */
export const draftChanges = (inputs: MappingInput[], draft: MappingDraft) => {
  const result: Record<string, number | null> = {};
  inputs.forEach((input) => {
    if (!(input.position in draft)) {
      return;
    }
    const typed = draft[input.position].trim();
    const next = typed === '' ? null : Number(typed);
    if (next !== input.sensor_order) {
      result[String(input.position)] = next;
    }
  });
  return result;
};
