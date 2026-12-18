/** The answer of measure_points/mx_va/repair - a check, or a repair once applied. */
export type MxVaRepairResult = {
  fields: number;
  sensors: number;
  /** Sensor numbers: on their field / moved back (or to move) / created (or to create). */
  ok: number[];
  moved: number[];
  created: number[];
  applied: boolean;
};

/** "mx 01, mx 07" - at most `limit` numbers, the rest as "…". */
export const sensorList = (numbers: number[], limit = 12) =>
  numbers.length
    ? numbers
        .slice(0, limit)
        .map((number) => `mx ${String(number).padStart(2, '0')}`)
        .join(', ') + (numbers.length > limit ? ', …' : '')
    : '–';

/** What a check found - and whether a repair has anything to do. */
export const repairSummary = (result: MxVaRepairResult) => {
  const pending = result.moved.length + result.created.length;
  if (result.applied) {
    return `${result.moved.length} sensor(s) moved back onto their field, ${result.created.length} created.`;
  }
  return pending
    ? `${pending} of ${result.sensors} sensor(s) need a repair.`
    : `All ${result.sensors} sensor(s) lie on their field.`;
};

/** A check found every sensor on its field - a repair would do nothing. */
export const nothingToRepair = (result: MxVaRepairResult | null) =>
  result !== null && !result.applied && result.moved.length + result.created.length === 0;
