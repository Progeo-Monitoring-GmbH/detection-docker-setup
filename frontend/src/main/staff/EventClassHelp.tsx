/**
 * What a measure-event class means, with a picture-book example plot: a
 * popover on a class's name (EventClassTip / EventClassTerm, shown on hover
 * and focus) and the "classes explained" overview of all of them
 * (EventClassGuide, on click). Definitions: docs/specs/measure_events_rating_guide.md.
 */
import { type ReactElement, type ReactNode } from 'react';
import { OverlayTrigger, Popover } from 'react-bootstrap';
import { QuestionCircle } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { repeatedTestId } from '../../testIds';
import { CLASS_EXAMPLES, type ExampleRole } from './eventClassExamples';
import { CLASS_COLORS, EVENT_CLASSES, type EventClass } from './measureEvents';
import './EventClassHelp.css';

const WIDTH = 240;
const HEIGHT = 84;
const PAD = 6;

/** How each role is drawn: the event's sensor strong, the others behind it. */
const ROLE_STYLE: Record<ExampleRole, { opacity: number; width: number; dash?: string }> = {
  sensor: { opacity: 1, width: 2.2 },
  neighbor: { opacity: 0.45, width: 2 },
  far: { opacity: 0.55, width: 1.5, dash: '4 3' },
};

const pointsOf = (values: number[]) =>
  values
    .map((value, index) => {
      const x = PAD + (index / (values.length - 1)) * (WIDTH - 2 * PAD);
      const y = HEIGHT - PAD - Math.min(1, Math.max(0, value)) * (HEIGHT - 2 * PAD);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

/** The class's example: its series over time, the sensor in the class's colour. */
const EventClassExample = ({ cls }: { cls: EventClass }) => {
  const { t } = useTranslation();
  const example = CLASS_EXAMPLES[cls];
  const color = CLASS_COLORS[cls];
  const roles = example.series.map((series) => series.role);
  return (
    <figure className="me-example" {...repeatedTestId('event-class-example', cls)}>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="me-example-plot" role="img" aria-label={t(`me_class_${cls}`)}>
        {(example.days ?? []).map((day) => {
          const x = PAD + day * (WIDTH - 2 * PAD);
          return <line key={day} x1={x} x2={x} y1={PAD} y2={HEIGHT - PAD} className="me-example-day" />;
        })}
        <line x1={PAD} x2={WIDTH - PAD} y1={HEIGHT - PAD} y2={HEIGHT - PAD} className="me-example-axis" />
        {example.series.map(({ role, values }) => {
          const style = ROLE_STYLE[role];
          return (
            <polyline
              key={role}
              points={pointsOf(values)}
              fill="none"
              stroke={role === 'far' ? 'var(--me-example-far)' : color}
              strokeOpacity={style.opacity}
              strokeWidth={style.width}
              strokeDasharray={style.dash}
              strokeLinejoin="round"
            />
          );
        })}
      </svg>
      <figcaption className="me-example-caption">
        <span>{t('me_example_time')}</span>
        {roles.length > 1 &&
          roles
            .slice()
            .reverse()
            .map((role) => (
              <span key={role} className="me-example-key">
                <span
                  className={`me-example-swatch me-example-swatch--${role}`}
                  style={role === 'far' ? undefined : { background: color }}
                  aria-hidden="true"
                />
                {t(`me_example_${role}`)}
              </span>
            ))}
      </figcaption>
    </figure>
  );
};

/** A class's explanation: its definition and the example. */
export const EventClassHelpBody = ({ cls }: { cls: EventClass }) => {
  const { t } = useTranslation();
  return (
    <div className="me-class-help">
      <div className="me-class-help-title">
        <span className="me-class-help-dot" style={{ background: CLASS_COLORS[cls] }} aria-hidden="true" />
        {t(`me_class_${cls}`)}
      </div>
      <p className="me-class-help-text">{t(`me_class_help_${cls}`)}</p>
      <EventClassExample cls={cls} />
    </div>
  );
};

const helpPopover = (cls: EventClass, body: ReactNode) => (
  <Popover id={`me-class-help-${cls}`} className="me-class-help-popover" {...repeatedTestId('event-class-help', cls)}>
    <Popover.Body>{body}</Popover.Body>
  </Popover>
);

/**
 * The class's explanation on hover and focus of `children` - one element
 * that takes a ref (a button, a span with tabIndex).
 */
export const EventClassTip = ({
  cls,
  children,
  placement = 'auto',
}: {
  cls: EventClass;
  children: ReactElement;
  placement?: 'auto' | 'top' | 'bottom' | 'left' | 'right';
}) => (
  <OverlayTrigger
    trigger={['hover', 'focus']}
    placement={placement}
    delay={{ show: 250, hide: 0 }}
    overlay={helpPopover(cls, <EventClassHelpBody cls={cls} />)}
  >
    {children}
  </OverlayTrigger>
);

/** A class's name in text: dotted underline, its explanation on hover / focus
 * (also by tap). `attributes`: e.g. a table's ROW_CLICK tag. */
export const EventClassTerm = ({
  cls,
  children,
  className = '',
  attributes,
}: {
  cls: EventClass;
  children: ReactNode;
  className?: string;
  attributes?: Record<string, string>;
}) => (
  <EventClassTip cls={cls}>
    <span className={`me-class-term ${className}`} tabIndex={0} {...attributes}>
      {children}
    </span>
  </EventClassTip>
);

/** "Classes explained": every class with its example at a glance (a click opens it, elsewhere closes it). */
export const EventClassGuide = ({ testId = 'event-class-guide' }: { testId?: string }) => {
  const { t } = useTranslation();
  const popover = (
    <Popover id="me-class-guide" className="me-class-guide-popover" data-testid={`${testId}-popover`}>
      <Popover.Header as="div" className="fw-semibold">
        {t('me_class_guide_title')}
      </Popover.Header>
      <Popover.Body>
        <div className="me-class-guide-grid">
          {EVENT_CLASSES.map((cls) => (
            <EventClassHelpBody key={cls} cls={cls} />
          ))}
        </div>
      </Popover.Body>
    </Popover>
  );
  return (
    <OverlayTrigger trigger="click" placement="auto" rootClose overlay={popover}>
      <button type="button" className="me-class-guide-button" data-testid={testId}>
        <QuestionCircle aria-hidden="true" />
        {t('me_class_guide')}
      </button>
    </OverlayTrigger>
  );
};
