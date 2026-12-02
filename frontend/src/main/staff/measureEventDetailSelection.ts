import {
  orderedSensors,
  reviewOfSensor,
  SENSOR_DISPLAY_CAP,
  strongestSensor,
  toggleSensor,
  type MeasureEventDetail,
  type MeasureEventSensorSeries,
} from './measureEvents';

/** The sensors being rated and the one of them in the EP/WP pane. */
export type Selection = { sensors: number[]; focus: number | null };

/** The sensor selected first: the strongest of the event (the first one without series). */
export const defaultSensor = (
  sensors: MeasureEventSensorSeries[],
  event: MeasureEventDetail['event'],
) => strongestSensor(sensors)?.sensor_order ?? event.sensor_orders[0] ?? null;

/** One sensor alone. */
export const soleSelection = (sensor: number): Selection => ({
  sensors: [sensor],
  focus: sensor,
});

/** The selection before the reviewer picks: the strongest sensor (none without one). */
export const strongestSelection = (strongest: number | null): Selection =>
  strongest == null ? { sensors: [], focus: null } : soleSelection(strongest);

/**
 * The first answer: my rating of the sensor selected first (the strongest) for
 * the form, and `expand` - that sensor is beyond the cap: all rows shown.
 */
export const detailSeed = (detail: MeasureEventDetail) => {
  const first = defaultSensor(detail.series.sensors, detail.event);
  const shownFirst = orderedSensors(detail.series.sensors)
    .slice(0, SENSOR_DISPLAY_CAP)
    .some((sensor) => sensor.sensor_order === first);
  return {
    mine: reviewOfSensor(detail.my_reviews ?? [], first),
    expand: first != null && !shownFirst,
  };
};

/** `sensor` added to / taken from the selection - the pane on it, or on the last one left. */
export const toggledSelection = (
  selection: Selection,
  sensor: number,
): Selection => {
  const sensors = toggleSensor(selection.sensors, sensor);
  return {
    sensors,
    focus: sensors.includes(sensor) ? sensor : sensors[sensors.length - 1],
  };
};

/**
 * Fewer rows: a selected sensor no longer shown gives way to the first one
 * shown - null while no hidden sensor is selected. `replaced`: none of the
 * selected ones is left (the form then shows my rating of the new one).
 */
export const collapsedSelection = (
  selection: Selection,
  hidden: Set<number>,
  order: number[],
) => {
  if (!selection.sensors.some((sensor) => hidden.has(sensor))) {
    return null;
  }
  const visible = selection.sensors.filter((sensor) => !hidden.has(sensor));
  const sensors = visible.length ? visible : order.slice(0, 1);
  const focus =
    selection.focus != null && sensors.includes(selection.focus)
      ? selection.focus
      : (sensors[0] ?? null);
  return { selection: { sensors, focus }, replaced: !visible.length };
};
