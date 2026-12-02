import type { KeyboardEvent, MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { repeatedTestId } from '../../testIds';
import {
  sensorTitle,
  type MeasureEventPlan,
  type MeasureEventPlanPoint,
  type MeasureEventSensorSeries,
} from './measureEvents';
import {
  drawOrder,
  minimapKind,
  minimapScale,
  minimapView,
  offPlanCount,
  PAD,
  type MinimapKind,
  type MinimapView,
} from './measureEventMinimapGeometry';

// The geometry lives next door; its specs import it from here.
export { minimapView, scaleBarMeters } from './measureEventMinimapGeometry';

/** Point radii as a share of the larger side - the map scales, they with it. */
const DOT = 0.012;
const EVENT_DOT = 0.022;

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
  if (!plan?.points.length) {
    return null;
  }
  const view = minimapView(plan.points);
  const roles = new Map(
    sensors.map((sensor) => [sensor.sensor_order, sensor.role]),
  );
  const names = new Map(
    sensors.map((sensor) => [sensor.sensor_order, sensor.name]),
  );
  const inEvent = (order: number) => roles.has(order);
  const scale = minimapScale(plan, view.width);

  return (
    <div className="me-minimap" data-testid="measure-events-minimap">
      <MinimapHead />
      <svg
        className="me-minimap-svg"
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t('me_minimap_title')}
      >
        {drawOrder(plan.points, inEvent, selected).map((point) => {
          const order = point.sensor_order;
          return (
            <MinimapSensor
              key={order}
              point={point}
              span={view.span}
              kind={minimapKind(inEvent(order), roles.get(order))}
              picked={selected.includes(order)}
              title={sensorTitle(
                t('me_chart_sensor_short', { order }),
                names.get(order),
              )}
              onSelect={onSelect}
            />
          );
        })}
        {scale.bar != null && scale.units > 0 && (
          <ScaleBar view={view} units={scale.units} />
        )}
      </svg>
      <div className="me-minimap-foot">
        {scale.bar != null && (
          <span data-testid="measure-events-minimap-scale-label">
            {t('me_minimap_scale', { meters: scale.bar })}
          </span>
        )}
        {!plan.scaled && <span>{t('me_minimap_unscaled')}</span>}
        <OffPlanNote count={offPlanCount(sensors, plan.points)} />
      </div>
    </div>
  );
};

/** The title and the legend: founder, recruit, other. */
const MinimapHead = () => {
  const { t } = useTranslation();
  return (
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
  );
};

type MinimapSensorProps = {
  point: MeasureEventPlanPoint;
  /** The view's unit of the radii. */
  span: number;
  kind: MinimapKind;
  picked: boolean;
  title: string;
  onSelect: (sensor: number, toggle: boolean) => void;
};

/** One measure point (a dm band: its line); an event sensor is a button picking it. */
const MinimapSensor = ({
  point,
  span,
  kind,
  picked,
  title,
  onSelect,
}: MinimapSensorProps) => {
  const order = point.sensor_order;
  const inEvent = kind !== 'other';
  const pick = (event: MouseEvent | KeyboardEvent) =>
    onSelect(order, event.ctrlKey || event.metaKey);
  const interactive = inEvent
    ? {
        role: 'button',
        tabIndex: 0,
        onClick: (e: MouseEvent) => pick(e),
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pick(e);
          }
        },
      }
    : {};
  return (
    <g
      className={`me-minimap-sensor me-minimap-sensor--${kind}${picked ? ' is-picked' : ''}`}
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
          r={span * (inEvent ? EVENT_DOT : DOT)}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </g>
  );
};

/** The scale bar in the lower left corner, `units` long (plan units). */
const ScaleBar = ({ view, units }: { view: MinimapView; units: number }) => {
  const x = view.x + view.width * PAD;
  const y = view.y + view.height * (1 - PAD / 2);
  return (
    <g className="me-minimap-scale" data-testid="measure-events-minimap-scale">
      <line
        x1={x}
        x2={x + units}
        y1={y}
        y2={y}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
};

/** The event's sensors without a measure point on the plan - nothing when all are placed. */
const OffPlanNote = ({ count }: { count: number }) => {
  const { t } = useTranslation();
  if (count <= 0) {
    return null;
  }
  return <span>{t('me_minimap_off_plan', { count })}</span>;
};

export default MeasureEventMinimap;
