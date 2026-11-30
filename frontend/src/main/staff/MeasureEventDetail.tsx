import { useEffect, useRef, useState } from 'react';
import { Button, Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useRequest } from '../../hooks/useRequest';
import { errorReason, showErrorBar } from '../../components/ui/Snackbar.jsx';
import { KeyChip } from '../../components/ui/KeyHints';
import { isTypingTarget } from '../../components/ui/keys';
import { useLatestRef } from '../../components/ui/useLatestRef';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import MeasureEventChart from './MeasureEventChart';
import MeasureEventKpis from './MeasureEventKpis';
import MeasureEventSensorGrid from './MeasureEventSensorGrid';
import {
  EVENT_CLASSES,
  measureEventUrl,
  RATING_LEVELS,
  reviewUrl,
  type EventClass,
  type MeasureEventDetail as MeasureEventDetailData,
  type MeasureEventReview,
  type MeasureEventRow,
  type RatingLevel,
  type Ratings,
} from './measureEvents';

type RatingGridProps = {
  value: Ratings;
  onChange: (ratings: Ratings) => void;
  activeClass: EventClass | null;
  onActiveClassChange: (cls: EventClass | null) => void;
};

/** The six classes with their five levels; a click sets a level, the same level again removes it. */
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
                  {level} %
                </button>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
};

const KEY_LEVELS: Record<string, RatingLevel> = {
  '0': 0,
  '1': 25,
  '2': 50,
  '3': 75,
  '4': 100,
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
      {parts.map((cls) => (
        <span key={cls} className={`me-class me-class--${cls} me-review-part`}>
          {t(`me_class_${cls}`)} <b>{review.ratings[cls]} %</b>
        </span>
      ))}
      {review.comment && (
        <div className="me-review-comment">{review.comment}</div>
      )}
    </li>
  );
};

type MeasureEventDetailProps = {
  id: number;
  onReviewed: (row: MeasureEventRow) => void;
};

/**
 * One event: head, feature cards, the combined chart (with further sensors
 * of the device on request), a mini chart per sensor, scores and the rating
 * form (keys 1-6, 0-4, Enter, Esc). Added and pinned sensors live here only -
 * the page keys the detail by event, so they reset with the event.
 */
const MeasureEventDetail = ({ id, onReviewed }: MeasureEventDetailProps) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [extraSensors, setExtraSensors] = useState<number[]>([]);
  const [pinned, setPinned] = useState<number | null>(null);
  // The form is seeded by the first answer only - adding sensors loads again.
  const seeded = useRef(false);
  const [ratings, setRatings] = useState<Ratings>({});
  const [comment, setComment] = useState('');
  const [activeClass, setActiveClass] = useState<EventClass | null>(null);
  const [saving, setSaving] = useState(false);

  const { data, loading, setData } = useRequest<MeasureEventDetailData>(
    measureEventUrl(id, extraSensors),
    {
      auth,
      onSuccess: (detail) => {
        if (seeded.current) {
          return;
        }
        seeded.current = true;
        setRatings(detail.my_review?.ratings ?? {});
        setComment(detail.my_review?.comment ?? '');
        setActiveClass(null);
      },
      onError: (error) => {
        showErrorBar(
          enqueueSnackbar,
          t('me_detail_load_failed', { reason: errorReason(error) }),
        );
        // Back to the sensors the chart shows.
        setExtraSensors(shownExtras.current);
      },
    },
  );
  const shownExtras = useLatestRef(
    (data?.series.sensors ?? [])
      .filter((sensor) => !sensor.in_event)
      .map((sensor) => sensor.sensor_order),
  );

  const hasRatings = Object.keys(ratings).length > 0;

  const save = () => {
    if (!hasRatings || saving || !data) {
      return;
    }
    setSaving(true);
    axiosConfig.perform_post(
      auth,
      reviewUrl(id),
      { ratings, comment },
      (response: {
        data: MeasureEventRow & { reviews: MeasureEventReview[] };
      }) => {
        const { reviews, ...row } = response.data;
        const mine: MeasureEventReview = {
          user: null,
          ratings,
          comment,
          updated_at: null,
        };
        setData((previous) =>
          previous
            ? { ...previous, index: row, my_review: mine, reviews }
            : previous,
        );
        setSaving(false);
        onReviewed(row);
      },
      (error: unknown) => {
        setSaving(false);
        showErrorBar(
          enqueueSnackbar,
          t('me_save_failed', { reason: errorReason(error) }),
        );
      },
    );
  };

  // Keys, like the Analyse page's: one listener on the window, reading the newest state.
  const latest = useLatestRef({ activeClass, ratings, save });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isTypingTarget(event.target)
      ) {
        return;
      }
      const {
        activeClass: active,
        ratings: current,
        save: saveNow,
      } = latest.current;
      if (event.key === 'Escape') {
        if (active) {
          setActiveClass(null);
        }
      } else if (event.key === 'Enter') {
        // Only on the page background or inside the detail: elsewhere a focused
        // button or select keeps its own Enter. In the detail a clicked level
        // button must not toggle again, so the click is prevented.
        const { target } = event;
        if (
          target === document.body ||
          (target instanceof Element && target.closest('.me-detail'))
        ) {
          event.preventDefault();
          saveNow();
        }
      } else if (active && event.key in KEY_LEVELS) {
        // 1-6 always pick a row, then 0-4 set a level in it and release the
        // row: the next digit picks a row again (1 3 2 2 = leak 75, step 50).
        setRatings({ ...current, [active]: KEY_LEVELS[event.key] });
        setActiveClass(null);
      } else if (/^[1-6]$/.test(event.key)) {
        setActiveClass(EVENT_CLASSES[Number(event.key) - 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [latest]);

  if (!data) {
    return loading ? (
      <Spinner
        size="sm"
        animation="border"
        data-testid="measure-events-detail-loading"
      />
    ) : null;
  }

  const { index, event, series, reviews } = data;
  // An added sensor taken out again is no longer pinned.
  const changeExtraSensors = (sensors: number[]) => {
    setExtraSensors(sensors);
    if (
      pinned !== null &&
      !sensors.includes(pinned) &&
      !event.sensor_orders.includes(pinned)
    ) {
      setPinned(null);
    }
  };
  const scoreEntries = EVENT_CLASSES.filter((cls) => event.scores[cls] != null);

  return (
    <div className="me-detail" data-testid="measure-events-detail-body">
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
          </dd>
        </div>
        <div>
          <dt>{t('me_col_sensors')}</dt>
          <dd>
            <b>{event.sensor_orders.join(', ')}</b>
          </dd>
        </div>
      </dl>

      {!event.complete && (
        <div
          className="alert alert-warning py-1 px-2 small mb-2"
          data-testid="measure-events-incomplete"
        >
          {t('me_incomplete_hint')}
        </div>
      )}

      <MeasureEventKpis
        features={event.features}
        sensorCount={event.sensor_orders.length}
        complete={event.complete}
        detectorVersion={event.detector_version}
      />

      {event.onset_at && event.peak_at && (
        <>
          <MeasureEventChart
            series={series}
            onsetAt={event.onset_at}
            peakAt={event.peak_at}
            endAt={event.end_at}
            pinned={pinned}
            onPin={setPinned}
            extraSensors={extraSensors}
            onExtraSensorsChange={changeExtraSensors}
            loading={loading}
          />
          <MeasureEventSensorGrid
            series={series}
            onsetAt={event.onset_at}
            peakAt={event.peak_at}
            endAt={event.end_at}
            pinned={pinned}
            onPin={setPinned}
          />
        </>
      )}

      <div className="me-facts">
        {scoreEntries.length > 0 && (
          <div className="me-scores" data-testid="measure-events-scores">
            <div className="me-scores-title">{t('me_scores')}</div>
            {scoreEntries.map((cls) => (
              <div key={cls} className={`me-score-row me-class--${cls}`}>
                <span className="me-score-name">{t(`me_class_${cls}`)}</span>
                <span className="me-score-bar">
                  <span
                    className="me-score-fill"
                    style={{
                      width: `${Math.round(Math.min(1, Math.max(0, event.scores[cls])) * 100)}%`,
                    }}
                  />
                </span>
                <b className="me-score">
                  {Math.round(event.scores[cls] * 100)} %
                </b>
              </div>
            ))}
          </div>
        )}
      </div>

      <div
        className="me-review-count"
        data-testid="measure-events-review-count"
      >
        <b>{t('me_review_count', { count: index.review_count })}</b>
      </div>

      <RatingGrid
        value={ratings}
        onChange={setRatings}
        activeClass={activeClass}
        onActiveClassChange={setActiveClass}
      />
      <Form.Control
        as="textarea"
        rows={2}
        className="me-comment"
        value={comment}
        maxLength={2000}
        placeholder={t('me_comment')}
        aria-label={t('me_comment')}
        onChange={(changed) => setComment(changed.target.value)}
        data-testid="measure-events-comment"
      />
      <div className="me-actions">
        <Button
          variant="primary"
          size="sm"
          disabled={!hasRatings || saving}
          onClick={save}
          data-testid="measure-events-save"
        >
          {saving ? <Spinner size="sm" animation="border" /> : t('me_save')}
        </Button>
        <span className="me-keys-hint">
          <KeyChip>Enter</KeyChip> {t('me_key_save')} <KeyChip>Esc</KeyChip>{' '}
          {t('me_key_clear')}
        </span>
      </div>

      {!data.my_review && index.review_count > 0 && (
        <div className="me-others-hidden text-muted small">
          {t('me_others_hidden')}
        </div>
      )}
      {reviews.length > 0 && (
        <div data-testid="measure-events-other-reviews">
          <div className="me-scores-title">{t('me_other_reviews')}</div>
          <ul className="me-reviews">
            {reviews.map((review) => (
              <ReviewRatings key={review.user ?? 'unknown'} review={review} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default MeasureEventDetail;
