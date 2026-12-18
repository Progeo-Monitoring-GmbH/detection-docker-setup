import { Button, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { KeyChip } from '../../components/ui/KeyHints';
import BadgePicker from '../../components/ui/kit/BadgePicker';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import { EventClassTerm, EventClassTip } from './EventClassHelp';
import {
  EVENT_CLASSES,
  levelWordKey,
  MANUAL_MAX_SENSORS,
  manualRegionProblem,
  MAX_REVIEW_SENSORS,
  RATING_LEVELS,
  type EventClass,
  type MarkRange,
  type MeasureEventDetail,
  type MeasureEventReview,
  type RatingLevel,
  type Ratings,
} from './measureEvents';

type RatingGridProps = {
  value: Ratings;
  onChange: (ratings: Ratings) => void;
  activeClass: EventClass | null;
  onActiveClassChange: (cls: EventClass | null) => void;
};

/** The seven classes with their five levels; a click sets a level, the same level again removes it. */
export const RatingGrid = ({
  value,
  onChange,
  activeClass,
  onActiveClassChange,
}: RatingGridProps) => {
  const { t } = useTranslation();
  const toggle = (cls: EventClass, level: RatingLevel) => {
    const next = { ...value };
    if (next[cls] === level) {
      delete next[cls];
    } else {
      next[cls] = level;
    }
    onChange(next);
  };
  return (
    <div className="me-rating-grid" data-testid="measure-events-rating-grid">
      {EVENT_CLASSES.map((cls, index) => {
        const active = activeClass === cls;
        return (
          <div
            key={cls}
            className={`me-rating-row me-class--${cls}${active ? ' me-rating-row--active' : ''}`}
            {...repeatedTestId('measure-events-rating-row', cls)}
          >
            {/* Hovered or focused: what the class means, with an example. */}
            <EventClassTip cls={cls}>
              <button
                type="button"
                className="me-rating-name"
                aria-pressed={active}
                onClick={() => onActiveClassChange(active ? null : cls)}
                {...repeatedTestId('measure-events-class', cls)}
              >
                <KeyChip>{String(index + 1)}</KeyChip>
                <b>{t(`me_class_${cls}`)}</b>
              </button>
            </EventClassTip>
            <span className="me-rating-levels">
              {RATING_LEVELS.map((level, levelIndex) => (
                <button
                  key={level}
                  type="button"
                  className={`me-level${value[cls] === level ? ' me-level--set' : ''}`}
                  aria-pressed={value[cls] === level}
                  onClick={() => toggle(cls, level)}
                  {...repeatedTestId('measure-events-level', `${cls}-${level}`)}
                >
                  {active && <KeyChip>{String(levelIndex)}</KeyChip>}
                  <LevelText level={level} />
                </button>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
};

/** A rating level: 0 and 100 in words ("Ausgeschlossen", "Definitiv"), the others as "75 %". */
const LevelText = ({ level }: { level: number }) => {
  const { t } = useTranslation();
  const word = levelWordKey(level);
  return <>{word ? t(word) : `${level} %`}</>;
};

const ReviewRatings = ({ review }: { review: MeasureEventReview }) => {
  const { t } = useTranslation();
  const parts = EVENT_CLASSES.filter((cls) => review.ratings[cls] != null);
  return (
    <li
      className="me-review"
      {...repeatedTestId('measure-events-review', review.user ?? '')}
    >
      <b>{review.user ?? '–'}</b>{' '}
      <b className="me-review-sensor">
        {review.sensor_order == null
          ? t('me_review_whole_event')
          : t('me_chart_sensor', { order: review.sensor_order })}
      </b>{' '}
      {parts.map((cls) => (
        <span key={cls} className={`me-class me-class--${cls} me-review-part`}>
          {t(`me_class_${cls}`)}{' '}
          <b>
            <LevelText level={review.ratings[cls]!} />
          </b>
        </span>
      ))}
      {review.comment && (
        <div className="me-review-comment">{review.comment}</div>
      )}
    </li>
  );
};

type MarkPanelProps = {
  range: MarkRange;
  sensors: number[];
  onSensorsChange: (sensors: number[]) => void;
  /** The device's sensors - what may be marked. */
  available: number[];
  saving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

type MarkSensorsProps = Pick<
  MarkPanelProps,
  'sensors' | 'onSensorsChange' | 'available'
>;

/** The marked region's sensors: badges, a search among the device's sensors, pasted lists. */
const MarkSensors = ({
  sensors,
  onSensorsChange,
  available,
}: MarkSensorsProps) => {
  const { t } = useTranslation();
  const toSensors = (text: string) =>
    text
      .split(/[,;\s]+/)
      .map(Number)
      .filter((order) => available.includes(order));
  return (
    <BadgePicker<number>
      selected={sensors}
      onChange={(next) => onSensorsChange(next.slice(0, MANUAL_MAX_SENSORS))}
      keyOf={(order) => order}
      badgeLabel={(order) => <b>{order}</b>}
      optionLabel={(order) => t('me_chart_sensor', { order })}
      search={(text) =>
        available.filter(
          (order) => String(order).includes(text) && !sensors.includes(order),
        )
      }
      fromText={toSensors}
      placeholder={t('me_extra_search')}
      emptyLabel={t('me_extra_none')}
      delay={0}
      testId="measure-events-mark-sensors"
    />
  );
};

type MarkActionsProps = Pick<
  MarkPanelProps,
  'saving' | 'onConfirm' | 'onCancel'
> & {
  /** Why the region cannot be created yet - null: it can. */
  problem: string | null;
};

/** "Create" (while the region is fine) and "cancel". */
const MarkActions = ({
  problem,
  saving,
  onConfirm,
  onCancel,
}: MarkActionsProps) => {
  const { t } = useTranslation();
  return (
    <div className="me-actions">
      <Button
        variant="primary"
        size="sm"
        disabled={problem !== null || saving}
        onClick={onConfirm}
        data-testid="measure-events-mark-confirm"
      >
        {saving ? (
          <Spinner size="sm" animation="border" />
        ) : (
          t('me_mark_confirm')
        )}
      </Button>
      <Button
        variant="outline-secondary"
        size="sm"
        onClick={onCancel}
        data-testid="measure-events-mark-cancel"
      >
        {t('me_cancel')}
      </Button>
    </div>
  );
};

/** The region dragged on the chart: from, to and its sensors (editable), then "create". */
export const MarkPanel = ({
  range,
  sensors,
  onSensorsChange,
  available,
  saving,
  onConfirm,
  onCancel,
}: MarkPanelProps) => {
  const { t } = useTranslation();
  const problem = manualRegionProblem(range, sensors.length);
  return (
    <div className="me-mark-panel" data-testid="measure-events-mark-panel">
      <div className="me-mark-title">
        <b>{t('me_mark_title')}</b>
      </div>
      <dl className="me-mark-facts">
        <div>
          <dt>{t('me_mark_from')}</dt>
          <dd data-testid="measure-events-mark-from">
            <b>{formatDate(range.from)}</b>
          </dd>
        </div>
        <div>
          <dt>{t('me_mark_to')}</dt>
          <dd data-testid="measure-events-mark-to">
            <b>{formatDate(range.to)}</b>
          </dd>
        </div>
        <div className="me-mark-sensors">
          <dt>{t('me_col_sensors')}</dt>
          <dd>
            <MarkSensors
              sensors={sensors}
              onSensorsChange={onSensorsChange}
              available={available}
            />
          </dd>
        </div>
      </dl>
      {problem && (
        <div
          className="me-mark-problem"
          data-testid="measure-events-mark-problem"
        >
          {t(problem, { max: MANUAL_MAX_SENSORS })}
        </div>
      )}
      <MarkActions
        problem={problem}
        saving={saving}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </div>
  );
};

type DetailHeadProps = {
  index: MeasureEventDetail['index'];
  event: MeasureEventDetail['event'];
};

/** Project, object, device, onset (a badge on a manual event) and the event's sensors. */
export const DetailHead = ({ index, event }: DetailHeadProps) => {
  const { t } = useTranslation();
  return (
    <dl className="me-head">
      <div>
        <dt>{t('me_col_project')}</dt>
        <dd>
          <b>{index.project_id}</b>
        </dd>
      </div>
      <div>
        <dt>{t('me_head_object')}</dt>
        <dd>
          <b>{index.location_name ?? '–'}</b>
        </dd>
      </div>
      <div>
        <dt>{t('me_col_device')}</dt>
        <dd>
          <b>{index.device_label}</b>
        </dd>
      </div>
      <div>
        <dt>{t('me_col_onset')}</dt>
        <dd>
          <b>{formatDate(event.onset_at)}</b>
          {event.origin !== 'detected' && (
            <span
              className="badge me-manual-badge"
              title={
                event.origin === 'manual' && event.created_by
                  ? t('me_manual_by', { user: event.created_by })
                  : t(`me_${event.origin}_title`)
              }
              data-testid={`measure-events-detail-${event.origin}`}
            >
              {t(`me_${event.origin}`)}
            </span>
          )}
        </dd>
      </div>
      <div>
        <dt>{t('me_col_sensors')}</dt>
        <dd>
          <b>{event.sensor_orders.join(', ')}</b>
        </dd>
      </div>
    </dl>
  );
};

/** The detector's score per class, as bars - nothing without scores. */
export const EventScores = ({
  scores,
}: {
  scores: MeasureEventDetail['event']['scores'];
}) => {
  const { t } = useTranslation();
  const entries = EVENT_CLASSES.filter((cls) => scores[cls] != null);
  return (
    <div className="me-facts">
      {entries.length > 0 && (
        <div className="me-scores" data-testid="measure-events-scores">
          <div className="me-scores-title">{t('me_scores')}</div>
          {entries.map((cls) => (
            <div key={cls} className={`me-score-row me-class--${cls}`}>
              <span className="me-score-name">
                <EventClassTerm cls={cls}>
                  {t(`me_class_${cls}`)}
                </EventClassTerm>
              </span>
              <span className="me-score-bar">
                <span
                  className="me-score-fill"
                  style={{
                    width: `${Math.round(Math.min(1, Math.max(0, scores[cls])) * 100)}%`,
                  }}
                />
              </span>
              <b className="me-score">{Math.round(scores[cls] * 100)} %</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

type RateTargetProps = {
  /** The sensors the rating goes to. */
  selected: number[];
  ratedCount: number;
  total: number;
};

/** Which sensors the rating goes to, my progress, and the hint (or the selection's limit). */
export const RateTarget = ({
  selected,
  ratedCount,
  total,
}: RateTargetProps) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="me-rate-target" data-testid="measure-events-rate-target">
        <b>
          {t('me_rate_target', {
            count: selected.length,
            sensors: selected.join(', '),
          })}
        </b>
        <span
          className="me-rate-progress"
          data-testid="measure-events-rate-progress"
        >
          {t('me_rate_progress', { rated: ratedCount, total })}
        </span>
      </div>
      <div className="me-rate-hint">
        {selected.length >= MAX_REVIEW_SENSORS ? (
          <span data-testid="measure-events-rate-max">
            {t('me_rate_max', { max: MAX_REVIEW_SENSORS })}
          </span>
        ) : (
          t('me_rate_hint')
        )}
      </div>
    </>
  );
};

type DetailActionsProps = {
  canSave: boolean;
  saving: boolean;
  onSave: () => void;
  /** "Next event" - no button without it. */
  onNext: (() => void) | undefined;
};

/** Save, "Next event" and the keys. */
export const DetailActions = ({
  canSave,
  saving,
  onSave,
  onNext,
}: DetailActionsProps) => {
  const { t } = useTranslation();
  return (
    <div className="me-actions">
      <Button
        variant="primary"
        size="sm"
        disabled={!canSave}
        onClick={onSave}
        data-testid="measure-events-save"
      >
        {saving ? <Spinner size="sm" animation="border" /> : t('me_save')}
      </Button>
      {onNext && (
        <Button
          variant="outline-secondary"
          size="sm"
          onClick={onNext}
          data-testid="measure-events-next"
        >
          {t('me_next_event')}
        </Button>
      )}
      <span className="me-keys-hint" data-testid="measure-events-keys-hint">
        <KeyChip>1</KeyChip>–<KeyChip>{String(EVENT_CLASSES.length)}</KeyChip>{' '}
        {t('me_key_class')} <KeyChip>0</KeyChip>–<KeyChip>4</KeyChip>{' '}
        {t('me_key_level')} <KeyChip>Enter</KeyChip> {t('me_key_save')}{' '}
        <KeyChip>Esc</KeyChip> {t('me_key_clear')} <KeyChip>[</KeyChip>{' '}
        <KeyChip>]</KeyChip> <KeyChip>←</KeyChip> <KeyChip>→</KeyChip>{' '}
        {t('me_key_sensor')} <KeyChip>N</KeyChip> {t('me_key_next')}
      </span>
    </div>
  );
};

type OtherReviewsProps = {
  reviews: MeasureEventReview[];
  /** Mine: the others stay hidden until I rated. */
  myReviewCount: number;
  reviewCount: number;
};

/** The others' ratings - hidden (a note) until I rated the event. */
export const OtherReviews = ({
  reviews,
  myReviewCount,
  reviewCount,
}: OtherReviewsProps) => {
  const { t } = useTranslation();
  return (
    <>
      {myReviewCount === 0 && reviewCount > 0 && (
        <div className="me-others-hidden text-muted small">
          {t('me_others_hidden')}
        </div>
      )}
      {reviews.length > 0 && (
        <div data-testid="measure-events-other-reviews">
          <div className="me-scores-title">{t('me_other_reviews')}</div>
          <ul className="me-reviews">
            {reviews.map((review, position) => (
              <ReviewRatings
                key={`${review.user ?? 'unknown'}-${review.sensor_order ?? 'all'}-${position}`}
                review={review}
              />
            ))}
          </ul>
        </div>
      )}
    </>
  );
};
