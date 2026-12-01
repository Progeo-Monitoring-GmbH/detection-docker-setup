/**
 * The measuring fields of a smartex® mx-va Lageplan (backend
 * helper/mx_va_plan.py): read from the plan PDF with its sensors and stored
 * among the plan's heat limitations - one area per field, named after its
 * sensors ("mx 07", "mx 07, mx 08"), with `sensors` (number and where its
 * box is). An area edited by hand loses `sensors`, its name still links it.
 * Points normalized to the plan image (0..1, y down) like every heat
 * limitation - not moved by the plan's point alignment.
 */
import type { HeatLimitation } from './sensorHeatmapTypes';

export type MxField = {
  id: string;
  name: string;
  points: Array<[number, number]>;
  /** The sensor numbers (sensor_order) measuring in the field. */
  sensors: number[];
};

/** As the backend's FIELD_NAME_RE. */
const FIELD_NAME = /^mx \d+(, mx \d+)*$/;
const FIELD_NUMBER = /mx (\d+)/g;

export const isMxField = (area: Pick<HeatLimitation, 'kind' | 'name'>) =>
  (area.kind ?? 'area') === 'area' && FIELD_NAME.test(area.name ?? '');

/** The mx-va fields among a plan's heat limitations, with their sensors. */
export const mxFieldsOf = (areas: HeatLimitation[] | null | undefined): MxField[] =>
  (areas ?? [])
    .filter((area) => isMxField(area) && Array.isArray(area.points) && area.points.length >= 3)
    .map((area) => {
      const sensors = new Set<number>(
        (area.sensors ?? []).map((sensor) => Number(sensor.pos)).filter(Number.isFinite),
      );
      for (const match of area.name.matchAll(FIELD_NUMBER)) {
        sensors.add(Number(match[1]));
      }
      return {
        id: area.id,
        name: area.name,
        points: area.points,
        sensors: [...sensors].sort((a, b) => a - b),
      };
    });

/** Sensor number -> its field. */
export const fieldBySensor = (fields: MxField[]) =>
  new Map(fields.flatMap((field) => field.sensors.map((sensor) => [sensor, field] as const)));
