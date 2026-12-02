import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useRequest } from '../../hooks/useRequest';
import { errorReason, showErrorBar } from '../../components/ui/Snackbar.jsx';
import {
  MANUAL_EVENT_URL,
  manualEventBody,
  manualRegionProblem,
  measureEventUrl,
  nextUnrated,
  orderedSensors,
  ratedSensors,
  reviewOfSensor,
  reviewUrl,
  SENSOR_DISPLAY_CAP,
  stepSensor,
  withMyRating,
  type EventClass,
  type MarkRange,
  type MeasureEventDetail,
  type MeasureEventReview,
  type MeasureEventRow,
  type Ratings,
} from './measureEvents';
import type { SensorRows } from './MeasureEventMoreSensors';
import {
  collapsedSelection,
  defaultSensor,
  soleSelection,
  strongestSelection,
  toggledSelection,
  type Selection,
} from './measureEventDetailSelection';

/** The rating form: a level per class, the comment and the class row picked by key. */
export const useRatingForm = () => {
  const [ratings, setRatings] = useState<Ratings>({});
  const [comment, setComment] = useState('');
  const [activeClass, setActiveClass] = useState<EventClass | null>(null);
  /** The ratings and comment of a review (mine of a sensor) - empty without one. */
  const fill = (review: MeasureEventReview | null) => {
    setRatings(review?.ratings ?? {});
    setComment(review?.comment ?? '');
  };
  /** As `fill`, and no class row picked. */
  const load = (review: MeasureEventReview | null) => {
    fill(review);
    setActiveClass(null);
  };
  return {
    ratings,
    setRatings,
    comment,
    setComment,
    activeClass,
    setActiveClass,
    fill,
    load,
  };
};

type RatingForm = ReturnType<typeof useRatingForm>;

/** The event's detail - `seed` runs once, with the first answer. */
export const useDetailRequest = (
  id: number,
  seed: (detail: MeasureEventDetail) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const seeded = useRef(false);
  const request = useRequest<MeasureEventDetail>(measureEventUrl(id), {
    auth,
    onSuccess: (detail) => {
      if (seeded.current) {
        return;
      }
      seeded.current = true;
      seed(detail);
    },
    onError: (error) => {
      showErrorBar(
        enqueueSnackbar,
        t('me_detail_load_failed', { reason: errorReason(error) }),
      );
    },
  });
  const { data } = request;
  const eventSensors = useMemo(
    () => data?.event.sensor_orders ?? [],
    [data?.event.sensor_orders],
  );
  const myReviews = useMemo(() => data?.my_reviews ?? [], [data?.my_reviews]);
  // The sensors I rated already (a check mark on the charts).
  const rated = useMemo(
    () => ratedSensors(myReviews, eventSensors),
    [myReviews, eventSensors],
  );
  return { ...request, eventSensors, myReviews, rated };
};

type DetailRequest = ReturnType<typeof useDetailRequest>;

type Expansion = {
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
};

/**
 * The event's sensors in the heat strip's order and the rows shown (the
 * first SENSOR_DISPLAY_CAP, or all), and the strongest one.
 */
const useSensorLayout = (
  data: MeasureEventDetail | null,
  expanded: boolean,
) => {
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
  const shownSensors = useMemo(
    () => (expanded ? ordered : ordered.slice(0, SENSOR_DISPLAY_CAP)),
    [expanded, ordered],
  );
  const moreCount = Math.max(0, ordered.length - SENSOR_DISPLAY_CAP);
  return { order, hidden, strongest, shownSensors, moreCount };
};

type SensorLayout = ReturnType<typeof useSensorLayout>;

/** The reviewer's pick - null: the strongest sensor, until the reviewer picks or a save moves on. */
const usePickedSelection = (strongest: number | null) => {
  const [picked, setPicked] = useState<Selection | null>(null);
  // Picked by the reviewer: the EP/WP pane stays on its sensor.
  const [pinned, setPinned] = useState(false);
  const selection = useMemo<Selection>(
    () => picked ?? strongestSelection(strongest),
    [picked, strongest],
  );
  return { selection, setPicked, pinned, setPinned };
};

type SensorRowsArgs = {
  layout: SensorLayout;
  expansion: Expansion;
  selection: Selection;
  setPicked: (selection: Selection) => void;
  /** The form: my rating of a sensor that took a hidden one's place. */
  refill: (sensor: number) => void;
};

/** The rows shown - selecting a hidden sensor shows all, fewer rows drop hidden selected ones. */
const useSensorRows = ({
  layout: { order, hidden, shownSensors, moreCount },
  expansion: { expanded, setExpanded },
  selection,
  setPicked,
  refill,
}: SensorRowsArgs) => {
  const reveal = (sensor: number) => {
    if (hidden.has(sensor)) {
      setExpanded(true);
    }
  };

  // Fewer rows: a selected sensor no longer shown gives way to the first one shown.
  const changeExpanded = (next: boolean) => {
    setExpanded(next);
    const collapsed = next
      ? null
      : collapsedSelection(selection, hidden, order);
    if (!collapsed) {
      return;
    }
    setPicked(collapsed.selection);
    const { focus } = collapsed.selection;
    if (collapsed.replaced && focus != null) {
      refill(focus);
    }
  };

  const rows: SensorRows = {
    sensors: shownSensors,
    moreCount,
    expanded,
    onExpandedChange: changeExpanded,
  };
  return { rows, reveal };
};

/**
 * The sensors being rated: at first the strongest; a pick selects one alone
 * (the form: my rating of it, else empty) or toggles it (the form kept).
 * Selecting a hidden sensor shows all rows, fewer rows drop hidden selected ones.
 */
export const useSensorSelection = (
  data: MeasureEventDetail | null,
  myReviews: MeasureEventReview[],
  form: RatingForm,
  expansion: Expansion,
) => {
  const layout = useSensorLayout(data, expansion.expanded);
  const { order } = layout;
  const { selection, setPicked, pinned, setPinned } = usePickedSelection(
    layout.strongest,
  );
  const { rows, reveal } = useSensorRows({
    layout,
    expansion,
    selection,
    setPicked,
    refill: (sensor) => form.fill(reviewOfSensor(myReviews, sensor)),
  });

  /**
   * One sensor alone (the form: my rating of it, else empty) - or, `toggle`,
   * added to / taken from the selection (the form kept).
   */
  const select = (sensor: number, toggle = false) => {
    if (toggle) {
      setPicked(toggledSelection(selection, sensor));
    } else {
      setPicked(soleSelection(sensor));
      form.load(reviewOfSensor(myReviews, sensor));
    }
    reveal(sensor);
    setPinned(true);
  };

  const step = (delta: number) => {
    const sensor = stepSensor(order, selection.focus, delta);
    if (sensor != null) {
      select(sensor);
    }
  };

  /** After a save: the next sensor I have not rated yet (after `from`), alone. */
  const showNextUnrated = (rated: number[], from: number) => {
    const next = nextUnrated(order, rated, from);
    if (next != null) {
      setPicked(soleSelection(next));
      reveal(next);
    }
  };

  return {
    selection,
    pinned,
    unpin: () => setPinned(false),
    rows,
    select,
    step,
    showNextUnrated,
  };
};

export type SensorSelection = ReturnType<typeof useSensorSelection>;

type ReviewSaveArgs = {
  id: number;
  request: DetailRequest;
  form: RatingForm;
  sensors: SensorSelection;
  /** See MeasureEventDetail's `onReviewed`. */
  onReviewed: (row: MeasureEventRow, done: boolean) => void;
};

type ReviewAnswer = {
  data: MeasureEventRow & {
    reviews: MeasureEventReview[];
    my_reviews?: MeasureEventReview[];
  };
};

/** Saves the form's rating for the selected sensors, then moves on to the next unrated one. */
export const useReviewSave = ({
  id,
  request,
  form,
  sensors,
  onReviewed,
}: ReviewSaveArgs) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [saving, setSaving] = useState(false);
  const { data, setData, myReviews, eventSensors } = request;
  const { ratings, comment } = form;
  const selected = sensors.selection.sensors;
  const canSave =
    Object.keys(ratings).length > 0 && !saving && selected.length > 0;

  const save = () => {
    if (!canSave || !data) {
      return;
    }
    setSaving(true);
    axiosConfig.perform_post(
      auth,
      reviewUrl(id),
      { ratings, comment, sensor_orders: selected },
      (response: ReviewAnswer) => {
        const { reviews, my_reviews: serverMine, ...row } = response.data;
        const mine =
          serverMine ?? withMyRating(myReviews, selected, ratings, comment);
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
          sensors.showNextUnrated(nowRated, selected[selected.length - 1]);
          form.load(null);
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

  return { save, saving, canSave };
};

/** Posts a marked region as a manual event - `saving` while it runs. */
const useManualEventCreate = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [saving, setSaving] = useState(false);

  const create = (
    body: ReturnType<typeof manualEventBody>,
    onCreated: (row: MeasureEventRow) => void,
  ) => {
    setSaving(true);
    axiosConfig.perform_post(
      auth,
      MANUAL_EVENT_URL,
      body,
      (response: { data: MeasureEventRow }) => {
        setSaving(false);
        onCreated(response.data);
      },
      (error: unknown) => {
        setSaving(false);
        showErrorBar(
          enqueueSnackbar,
          t('me_mark_failed', { reason: errorReason(error) }),
        );
      },
    );
  };

  return { saving, create };
};

/** "Mark a region": a span dragged on the chart becomes a manual event (its sensors: the event's, editable). */
export const useMarkRegion = (
  data: MeasureEventDetail | null,
  eventSensors: number[],
  onMarked: ((row: MeasureEventRow) => void) | undefined,
) => {
  const [marking, setMarking] = useState(false);
  const [draft, setDraft] = useState<MarkRange | null>(null);
  // The region's sensors - null: the event's.
  const [draftSensors, setDraftSensors] = useState<number[] | null>(null);
  const { saving, create } = useManualEventCreate();

  const stop = () => {
    setMarking(false);
    setDraft(null);
    setDraftSensors(null);
  };

  // The marked region's sensors: as edited, else the event's.
  const sensors = draftSensors ?? eventSensors;

  const confirm = () => {
    if (!data || !draft || saving) {
      return;
    }
    if (manualRegionProblem(draft, sensors.length) !== null) {
      return;
    }
    create(
      manualEventBody(data.index.project_id, data.event.device_id, draft, {
        sensor_orders: sensors,
      }),
      (row) => {
        stop();
        onMarked?.(row);
      },
    );
  };

  return {
    marking,
    changeMarking: (next: boolean) => (next ? setMarking(true) : stop()),
    draft,
    setDraft,
    sensors,
    setSensors: setDraftSensors,
    saving,
    /** A marked region waits for "create" (the mark panel shows). */
    open: marking && draft !== null,
    stop,
    confirm,
  };
};

export type MarkRegion = ReturnType<typeof useMarkRegion>;
