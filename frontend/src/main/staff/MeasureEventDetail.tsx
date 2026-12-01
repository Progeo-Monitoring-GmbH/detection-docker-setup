import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useRequest } from '../../hooks/useRequest';
import { errorReason, showErrorBar } from '../../components/ui/Snackbar.jsx';
import { KeyChip } from '../../components/ui/KeyHints';
import BadgePicker from '../../components/ui/kit/BadgePicker';
import { isTypingTarget } from '../../components/ui/keys';
import { useLatestRef } from '../../components/ui/useLatestRef';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import MeasureEventChart from './MeasureEventChart';
import MeasureEventKpis from './MeasureEventKpis';
import MeasureEventMinimap from './MeasureEventMinimap';
import MeasureEventSensorGrid from './MeasureEventSensorGrid';
import {
  EVENT_CLASSES,
  MANUAL_EVENT_URL,
  MANUAL_MAX_SENSORS,
  manualEventBody,
  manualRegionProblem,
  MAX_REVIEW_SENSORS,
  measureEventUrl,
  nextUnrated,
  orderedSensors,
  RATING_LEVELS,
  levelWordKey,
  pressedDigit,
  ratedSensors,
  reviewOfSensor,
  reviewUrl,
  SENSOR_DISPLAY_CAP,
  sensorLines,
  stepSensor,
  strongestSensor,
  toggleSensor,
  viewSpan,
  withMyRating,
  type ChartView,
  type EventClass,
  type MarkRange,
  type MeasureEventDetail as MeasureEventDetailData,
  type MeasureEventReview,
  type MeasureEventRow,
  type MeasureEventSensorSeries,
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

/** The keys picking a class row: 1 to the number of classes (1-7). */
const CLASS_KEYS = new RegExp(`^[1-${EVENT_CLASSES.length}]$`);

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
  const toSensors = (text: string) =>
    text
      .split(/[,;\s]+/)
      .map(Number)
      .filter((order) => available.includes(order));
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
            <BadgePicker<number>
              selected={sensors}
              onChange={(next) =>
                onSensorsChange(next.slice(0, MANUAL_MAX_SENSORS))
              }
              keyOf={(order) => order}
              badgeLabel={(order) => <b>{order}</b>}
              optionLabel={(order) => t('me_chart_sensor', { order })}
              search={(text) =>
                available.filter(
                  (order) =>
                    String(order).includes(text) && !sensors.includes(order),
                )
              }
              fromText={toSensors}
              placeholder={t('me_extra_search')}
              emptyLabel={t('me_extra_none')}
              delay={0}
              testId="measure-events-mark-sensors"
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
    </div>
  );
};

type MeasureEventDetailProps = {
  id: number;
  /**
   * A rating was saved - `done`: every sensor of the event is rated by me now
   * (the page goes on to the next event), else the detail stays on the event.
   */
  onReviewed: (row: MeasureEventRow, done: boolean) => void;
  /** "Next event" (button, key N) - `row`: the event's list row as it is now. */
  onNext?: (row: MeasureEventRow) => void;
  /** A region marked on the chart was saved as a manual event: open it. */
  onMarked?: (row: MeasureEventRow) => void;
};

/** The sensors being rated and the one of them in the EP/WP pane. */
type Selection = { sensors: number[]; focus: number | null };

/**
 * One event: head, feature cards, the combined chart, a mini chart per
 * sensor, scores and the rating form (keys 1-7, 0-4, Enter, Esc). The rating
 * is per sensor: it goes to the selected ones - at first the strongest; a
 * click on a heat row or a mini selects that sensor, Ctrl/⌘ + click several,
 * [ ] or ← → step through the event's sensors. After a save the next sensor
 * not rated by me is selected; the page goes on to the next event once all
 * are rated, or on "Next event" (N). The selection lives here only - the page
 * keys the detail by event, so it resets with the event. "Mark a region": a
 * span dragged on the chart becomes a manual event (its sensors: the event's,
 * editable) that opens for rating.
 */
const MeasureEventDetail = ({
  id,
  onReviewed,
  onNext,
  onMarked,
}: MeasureEventDetailProps) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  // null: the strongest sensor, until the reviewer picks or a save moves on.
  const [picked, setPicked] = useState<Selection | null>(null);
  // Picked by the reviewer: the EP/WP pane stays on its sensor.
  const [pinned, setPinned] = useState(false);
  // All sensors shown, not only the first SENSOR_DISPLAY_CAP - the one source: selecting
  // a hidden sensor sets it, collapsing replaces hidden selected ones.
  const [expanded, setExpanded] = useState(false);
  const seeded = useRef(false);
  const [ratings, setRatings] = useState<Ratings>({});
  const [comment, setComment] = useState('');
  const [activeClass, setActiveClass] = useState<EventClass | null>(null);
  const [saving, setSaving] = useState(false);
  // The chart: zoomed to the event or the whole window; marking a region.
  const [view, setView] = useState<ChartView>('event');
  const [marking, setMarking] = useState(false);
  const [draft, setDraft] = useState<MarkRange | null>(null);
  // The region's sensors - null: the event's.
  const [draftSensors, setDraftSensors] = useState<number[] | null>(null);
  const [markSaving, setMarkSaving] = useState(false);

  const { data, loading, setData } = useRequest<MeasureEventDetailData>(
    measureEventUrl(id),
    {
      auth,
      onSuccess: (detail) => {
        if (seeded.current) {
          return;
        }
        seeded.current = true;
        // The form shows my rating of the sensor selected first (the strongest).
        const first = defaultSensor(detail.series.sensors, detail.event);
        const mine = reviewOfSensor(detail.my_reviews ?? [], first);
        // A strongest sensor beyond the cap: all rows shown.
        const shownFirst = orderedSensors(detail.series.sensors)
          .slice(0, SENSOR_DISPLAY_CAP)
          .some((sensor) => sensor.sensor_order === first);
        if (first != null && !shownFirst) {
          setExpanded(true);
        }
        setRatings(mine?.ratings ?? {});
        setComment(mine?.comment ?? '');
        setActiveClass(null);
      },
      onError: (error) => {
        showErrorBar(
          enqueueSnackbar,
          t('me_detail_load_failed', { reason: errorReason(error) }),
        );
      },
    },
  );

  const eventSensors = useMemo(
    () => data?.event.sensor_orders ?? [],
    [data?.event.sensor_orders],
  );
  const myReviews = useMemo(() => data?.my_reviews ?? [], [data?.my_reviews]);
  const ordered = useMemo(
    () => orderedSensors(data?.series.sensors ?? []),
    [data?.series.sensors],
  );
  // The order the step keys and "next unrated" walk: the shown one (hidden sensors too).
  const order = useMemo(
    () => ordered.map((sensor) => sensor.sensor_order),
    [ordered],
  );
  const hidden = useMemo(
    () => new Set(order.slice(SENSOR_DISPLAY_CAP)),
    [order],
  );
  const strongest = useMemo(
    () => (data ? defaultSensor(data.series.sensors, data.event) : null),
    [data],
  );
  const selection = useMemo<Selection>(
    () =>
      picked ??
      (strongest == null
        ? { sensors: [], focus: null }
        : { sensors: [strongest], focus: strongest }),
    [picked, strongest],
  );
  const rated = useMemo(
    () => ratedSensors(myReviews, eventSensors),
    [myReviews, eventSensors],
  );
  const shownSensors = useMemo(
    () => (expanded ? ordered : ordered.slice(0, SENSOR_DISPLAY_CAP)),
    [expanded, ordered],
  );
  const moreCount = Math.max(0, ordered.length - SENSOR_DISPLAY_CAP);

  const hasRatings = Object.keys(ratings).length > 0;

  /**
   * One sensor alone (the form: my rating of it, else empty) - or, `toggle`,
   * added to / taken from the selection (the form kept).
   */
  const select = (sensor: number, toggle = false) => {
    if (toggle) {
      const sensors = toggleSensor(selection.sensors, sensor);
      setPicked({
        sensors,
        focus: sensors.includes(sensor) ? sensor : sensors[sensors.length - 1],
      });
    } else {
      setPicked({ sensors: [sensor], focus: sensor });
      const mine = reviewOfSensor(myReviews, sensor);
      setRatings(mine?.ratings ?? {});
      setComment(mine?.comment ?? '');
      setActiveClass(null);
    }
    if (hidden.has(sensor)) {
      setExpanded(true);
    }
    setPinned(true);
  };

  // Fewer rows: a selected sensor no longer shown gives way to the first one shown.
  const changeExpanded = (next: boolean) => {
    setExpanded(next);
    if (next || !selection.sensors.some((sensor) => hidden.has(sensor))) {
      return;
    }
    const visible = selection.sensors.filter((sensor) => !hidden.has(sensor));
    const sensors = visible.length ? visible : order.slice(0, 1);
    const focus =
      selection.focus != null && sensors.includes(selection.focus)
        ? selection.focus
        : (sensors[0] ?? null);
    setPicked({ sensors, focus });
    if (!visible.length && focus != null) {
      const mine = reviewOfSensor(myReviews, focus);
      setRatings(mine?.ratings ?? {});
      setComment(mine?.comment ?? '');
    }
  };

  const step = (delta: number) => {
    const sensor = stepSensor(order, selection.focus, delta);
    if (sensor != null) {
      select(sensor);
    }
  };

  const goNext = () => {
    if (data) {
      onNext?.(data.index);
    }
  };

  const save = () => {
    const sensors = selection.sensors;
    if (!hasRatings || saving || !data || sensors.length === 0) {
      return;
    }
    setSaving(true);
    axiosConfig.perform_post(
      auth,
      reviewUrl(id),
      { ratings, comment, sensor_orders: sensors },
      (response: {
        data: MeasureEventRow & {
          reviews: MeasureEventReview[];
          my_reviews?: MeasureEventReview[];
        };
      }) => {
        const { reviews, my_reviews: serverMine, ...row } = response.data;
        const mine =
          serverMine ?? withMyRating(myReviews, sensors, ratings, comment);
        const nowRated = ratedSensors(mine, eventSensors);
        const done = eventSensors.every((sensor) => nowRated.includes(sensor));
        setData((previous) =>
          previous
            ? { ...previous, index: row, my_reviews: mine, reviews }
            : previous,
        );
        setSaving(false);
        if (!done) {
          // On to the next sensor I have not rated yet, with an empty form.
          const next = nextUnrated(order, nowRated, sensors[sensors.length - 1]);
          if (next != null) {
            setPicked({ sensors: [next], focus: next });
            if (hidden.has(next)) {
              setExpanded(true);
            }
          }
          setRatings({});
          setComment('');
          setActiveClass(null);
        }
        onReviewed(row, done);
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

  const stopMarking = () => {
    setMarking(false);
    setDraft(null);
    setDraftSensors(null);
  };

  // The marked region's sensors: as edited, else the event's.
  const regionSensors = draftSensors ?? eventSensors;
  const markOpen = marking && draft !== null;

  const confirmMark = () => {
    if (!data || !draft || markSaving) {
      return;
    }
    if (manualRegionProblem(draft, regionSensors.length) !== null) {
      return;
    }
    setMarkSaving(true);
    axiosConfig.perform_post(
      auth,
      MANUAL_EVENT_URL,
      manualEventBody(data.index.project_id, data.event.device_id, draft, {
        sensor_orders: regionSensors,
      }),
      (response: { data: MeasureEventRow }) => {
        setMarkSaving(false);
        stopMarking();
        onMarked?.(response.data);
      },
      (error: unknown) => {
        setMarkSaving(false);
        showErrorBar(
          enqueueSnackbar,
          t('me_mark_failed', { reason: errorReason(error) }),
        );
      },
    );
  };

  // Keys, like the Analyse page's: one listener on the window, reading the newest state.
  const latest = useLatestRef({
    activeClass,
    ratings,
    save,
    marking,
    markOpen,
    confirmMark,
    step,
    goNext,
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Taken by someone else already (a focused widget), typed, or held down.
      if (
        event.defaultPrevented ||
        event.repeat ||
        isTypingTarget(event.target)
      ) {
        return;
      }
      const {
        activeClass: active,
        ratings: current,
        save: saveNow,
        marking: markingNow,
        markOpen: markOpenNow,
        confirmMark: confirmMarkNow,
        step: stepNow,
        goNext: goNextNow,
      } = latest.current;
      // [ ] step through the sensors - on a German keyboard they come with AltGr (Ctrl + Alt).
      if (event.key === '[' || event.key === ']') {
        const altGr = event.ctrlKey && event.altKey;
        if (!event.metaKey && (altGr || !(event.ctrlKey || event.altKey))) {
          event.preventDefault();
          stepNow(event.key === ']' ? 1 : -1);
        }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      // Before the arrows: with Num Lock off the keypad's 4 and 6 report ArrowLeft/Right.
      const digit = pressedDigit(event);
      if (digit !== null) {
        if (active && digit in KEY_LEVELS) {
          // 1-7 always pick a row, then 0-4 set a level in it and release the
          // row: the next digit picks a row again (1 3 2 2 = leak 75, step 50).
          event.preventDefault();
          setRatings({ ...current, [active]: KEY_LEVELS[digit] });
          setActiveClass(null);
        } else if (CLASS_KEYS.test(digit)) {
          event.preventDefault();
          setActiveClass(EVENT_CLASSES[Number(digit) - 1]);
        }
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        stepNow(event.key === 'ArrowRight' ? 1 : -1);
      } else if (event.key === 'n' || event.key === 'N') {
        // Not while a marked region waits for "create".
        if (!markOpenNow) {
          goNextNow();
        }
      } else if (event.key === 'Escape') {
        if (active) {
          setActiveClass(null);
        } else if (markingNow) {
          setMarking(false);
          setDraft(null);
          setDraftSensors(null);
        }
      } else if (event.key === 'Enter') {
        // Only on the page background or inside the detail: elsewhere a focused
        // button or select keeps its own Enter. In the detail a clicked level
        // button must not toggle again, so the click is prevented.
        const { target } = event;
        if (
          target === document.body ||
          (target instanceof Element &&
            target.closest('.me-detail, .me-keys-scope'))
        ) {
          event.preventDefault();
          // The open mark panel takes Enter: it creates the event, no rating is saved.
          if (markOpenNow) {
            confirmMarkNow();
          } else {
            saveNow();
          }
        }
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
  const scoreEntries = EVENT_CLASSES.filter((cls) => event.scores[cls] != null);
  const manual = event.origin === 'manual';
  // A manual event is complete: the reviewer set its end.
  const complete = event.complete || manual;
  const visibleRange =
    event.onset_at && event.peak_at
      ? viewSpan(
          view,
          series.times,
          event.onset_at,
          event.peak_at,
          event.end_at,
        )
      : null;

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
            {manual && (
              <span
                className="badge me-manual-badge"
                title={
                  event.created_by
                    ? t('me_manual_by', { user: event.created_by })
                    : t('me_manual_title')
                }
                data-testid="measure-events-detail-manual"
              >
                {t('me_manual')}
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

      {!complete && (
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
        complete={complete}
        detectorVersion={event.detector_version}
        onsetAt={event.onset_at}
        peakAt={event.peak_at}
        endAt={event.end_at}
        lines={sensorLines(series.sensors)}
      />

      <MeasureEventMinimap
        plan={series.plan}
        sensors={series.sensors}
        selected={selection.sensors}
        onSelect={select}
      />

      {event.onset_at && event.peak_at && (
        <>
          <MeasureEventChart
            series={series}
            sensors={shownSensors}
            moreCount={moreCount}
            expanded={expanded}
            onExpandedChange={changeExpanded}
            onsetAt={event.onset_at}
            peakAt={event.peak_at}
            endAt={event.end_at}
            selected={selection.sensors}
            focus={selection.focus}
            pinned={pinned}
            onSelect={select}
            onUnpin={() => setPinned(false)}
            rated={rated}
            view={view}
            onViewChange={setView}
            marking={marking}
            onMarkingChange={(next) =>
              next ? setMarking(true) : stopMarking()
            }
            draft={draft}
            onMark={setDraft}
          />
          {markOpen && draft && (
            <MarkPanel
              range={draft}
              sensors={regionSensors}
              onSensorsChange={setDraftSensors}
              available={series.available_sensors}
              saving={markSaving}
              onConfirm={confirmMark}
              onCancel={stopMarking}
            />
          )}
          <MeasureEventSensorGrid
            series={series}
            sensors={shownSensors}
            moreCount={moreCount}
            expanded={expanded}
            onExpandedChange={changeExpanded}
            onsetAt={event.onset_at}
            peakAt={event.peak_at}
            endAt={event.end_at}
            selected={selection.sensors}
            rated={rated}
            onSelect={select}
            visibleRange={visibleRange}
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

      <div className="me-rate-target" data-testid="measure-events-rate-target">
        <b>
          {t('me_rate_target', {
            count: selection.sensors.length,
            sensors: selection.sensors.join(', '),
          })}
        </b>
        <span
          className="me-rate-progress"
          data-testid="measure-events-rate-progress"
        >
          {t('me_rate_progress', {
            rated: rated.length,
            total: eventSensors.length,
          })}
        </span>
      </div>
      <div className="me-rate-hint">
        {selection.sensors.length >= MAX_REVIEW_SENSORS ? (
          <span data-testid="measure-events-rate-max">
            {t('me_rate_max', { max: MAX_REVIEW_SENSORS })}
          </span>
        ) : (
          t('me_rate_hint')
        )}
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
          disabled={!hasRatings || saving || selection.sensors.length === 0}
          onClick={save}
          data-testid="measure-events-save"
        >
          {saving ? <Spinner size="sm" animation="border" /> : t('me_save')}
        </Button>
        {onNext && (
          <Button
            variant="outline-secondary"
            size="sm"
            onClick={goNext}
            data-testid="measure-events-next"
          >
            {t('me_next_event')}
          </Button>
        )}
        <span className="me-keys-hint" data-testid="measure-events-keys-hint">
          <KeyChip>1</KeyChip>–<KeyChip>{String(EVENT_CLASSES.length)}</KeyChip>{' '}
          {t('me_key_class')} <KeyChip>0</KeyChip>–<KeyChip>4</KeyChip>{' '}
          {t('me_key_level')} <KeyChip>Enter</KeyChip> {t('me_key_save')}{' '}
          <KeyChip>Esc</KeyChip>{' '}
          {t('me_key_clear')} <KeyChip>[</KeyChip> <KeyChip>]</KeyChip>{' '}
          <KeyChip>←</KeyChip> <KeyChip>→</KeyChip> {t('me_key_sensor')}{' '}
          <KeyChip>N</KeyChip> {t('me_key_next')}
        </span>
      </div>

      {myReviews.length === 0 && index.review_count > 0 && (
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
    </div>
  );
};

/** The sensor selected first: the strongest of the event (the first one without series). */
const defaultSensor = (
  sensors: MeasureEventSensorSeries[],
  event: MeasureEventDetailData['event'],
) => strongestSensor(sensors)?.sensor_order ?? event.sensor_orders[0] ?? null;

export default MeasureEventDetail;
