import type { KeyboardEvent, MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { repeatedTestId } from '../../testIds';
import {
  sensorTitle,
  type MeasureEventPlan,
  type MeasureEventPlanPoint,
  type MeasureEventSensorSeries,
} from './measureEvents';

/** Room around the points, as a share of the larger side. */
const PAD = 0.06;
/** Point radii as a share of the larger side - the map scales, they with it. */
const DOT = 0.012;
const EVENT_DOT = 0.022;
/** The scale bar: about this share of the map's width, in a round length. */
const BAR_SHARE = 0.25;
const BAR_STEPS = [1, 2, 5];

export type MinimapView = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The larger side without the room around - the unit of the radii. */
  span: number;
};

/** The view box around every point and band end, the same scale both ways (the SVG keeps its aspect). */
export const minimapView = (points: MeasureEventPlanPoint[]): MinimapView => {
  const xs = points.flatMap((p) => (p.x_end == null ? [p.x] : [p.x, p.x_end]));
  const ys = points.flatMap((p) => (p.y_end == null ? [p.y] : [p.y, p.y_end]));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...ys) - minY;
  // A single point (or a row): a square around it, never a box of no size.
  const span = Math.max(width, height) || 1;
  const pad = span * PAD;
  return {
    x: minX - pad - (span - width) * (width ? 0 : 0.5),
    y: minY - pad - (span - height) * (height ? 0 : 0.5),
    width: (width || span) + 2 * pad,
    height: (height || span) + 2 * pad,
    span,
  };
};

/** A round length (1, 2, 5 x 10^n m) of about BAR_SHARE of `widthMeters`. */
export const scaleBarMeters = (widthMeters: number) => {
  const target = widthMeters * BAR_SHARE;
  if (!(target > 0)) {
    return null;
  }
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [...BAR_STEPS].reverse().find((s) => s * power <= target) ?? 1;
  return step * power;
};

type Props = {
  plan: MeasureEventPlan | null | undefined;
  /** The event's sensors (their role: founder / recruit). */
  sensors: MeasureEventSensorSeries[];
  /** The sensors picked for rating - framed. */
  selected: number[];
  onSelect: (sensor: number, toggle: boolean) => void;
};

/**
 * The event on the plan, true to scale: the device's measure points (a dm band
 * as its line) - the event's sensors in colour (founders filled, recruits as
 * rings), the picked ones framed, all others grey. A click on an event sensor
 * picks it (Ctrl/Cmd: adds it). A scale bar when the plan is calibrated; a
 * note when the plan's image is unknown (normalized places: the aspect may be
 * off). Nothing without measure points.
 */
const MeasureEventMinimap = ({ plan, sensors, selected, onSelect }: Props) => {
  const { t } = useTranslation();
  if (!plan || !plan.points.length) {
    return null;
  }
  const view = minimapView(plan.points);
  const roles = new Map(sensors.map((sensor) => [sensor.sensor_order, sensor.role]));
  const names = new Map(sensors.map((sensor) => [sensor.sensor_order, sensor.name]));
  const inEvent = (order: number) => roles.has(order);
  // Grey below, the event on top, the picked ones last.
  const ordered = [...plan.points].sort(
    (a, b) =>
      Number(inEvent(a.sensor_order)) - Number(inEvent(b.sensor_order)) ||
      Number(selected.includes(a.sensor_order)) - Number(selected.includes(b.sensor_order)),
  );
  const placed = sensors.filter((sensor) =>
    plan.points.some((point) => point.sensor_order === sensor.sensor_order),
  ).length;
  const meters =
    plan.scaled && plan.meters_per_pixel ? view.width * plan.meters_per_pixel : null;
  const bar = meters == null ? null : scaleBarMeters(meters);
  const barUnits = bar == null || !plan.meters_per_pixel ? 0 : bar / plan.meters_per_pixel;

  const pick = (order: number, event: MouseEvent | KeyboardEvent) =>
    onSelect(order, event.ctrlKey || event.metaKey);

  return (
    <div className="me-minimap" data-testid="measure-events-minimap">
      <div className="me-minimap-head">
        <span className="me-minimap-title">{t('me_minimap_title')}</span>
        <span className="me-minimap-legend">
          <span className="me-minimap-key me-minimap-key--founder" />
          {t('me_role_founder')}
          <span className="me-minimap-key me-minimap-key--recruit" />
          {t('me_role_recruit')}
          <span className="me-minimap-key me-minimap-key--other" />
          {t('me_minimap_other')}
        </span>
      </div>
      <svg
        className="me-minimap-svg"
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t('me_minimap_title')}
      >
        {ordered.map((point) => {
          const order = point.sensor_order;
          const role = roles.get(order);
          const event = inEvent(order);
          const kind = !event ? 'other' : role === 'recruit' ? 'recruit' : 'founder';
          const picked = selected.includes(order);
          const className = `me-minimap-sensor me-minimap-sensor--${kind}${picked ? ' is-picked' : ''}`;
          const title = sensorTitle(t('me_chart_sensor_short', { order }), names.get(order));
          const interactive = event
            ? {
                role: 'button',
                tabIndex: 0,
                onClick: (e: MouseEvent) => pick(order, e),
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    pick(order, e);
                  }
                },
              }
            : {};
          return (
            <g
              key={order}
              className={className}
              {...repeatedTestId('measure-events-minimap-sensor', order)}
              {...interactive}
            >
              <title>{title}</title>
              {point.x_end != null && point.y_end != null ? (
                <line
                  x1={point.x}
                  y1={point.y}
                  x2={point.x_end}
                  y2={point.y_end}
                  vectorEffect="non-scaling-stroke"
                />
              ) : (
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={view.span * (event ? EVENT_DOT : DOT)}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          );
        })}
        {bar != null && barUnits > 0 && (
          <g className="me-minimap-scale" data-testid="measure-events-minimap-scale">
            <line
              x1={view.x + view.width * PAD}
              x2={view.x + view.width * PAD + barUnits}
              y1={view.y + view.height * (1 - PAD / 2)}
              y2={view.y + view.height * (1 - PAD / 2)}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        )}
      </svg>
      <div className="me-minimap-foot">
        {bar != null && (
          <span data-testid="measure-events-minimap-scale-label">
            {t('me_minimap_scale', { meters: bar })}
          </span>
        )}
        {!plan.scaled && <span>{t('me_minimap_unscaled')}</span>}
        {placed < sensors.length && (
          <span>
            {t('me_minimap_off_plan', { count: sensors.length - placed })}
          </span>
        )}
      </div>
    </div>
  );
};

export default MeasureEventMinimap;
