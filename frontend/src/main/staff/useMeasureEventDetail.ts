import { useState } from 'react';
import {
  useDetailRequest,
  useMarkRegion,
  useRatingForm,
  useReviewSave,
  useSensorSelection,
} from './measureEventDetailHooks';
import { useDetailKeys } from './measureEventDetailKeys';
import { detailSeed } from './measureEventDetailSelection';
import type { ChartView, MeasureEventRow } from './measureEvents';

type RatingForm = ReturnType<typeof useRatingForm>;

type DetailCallbacks = {
  /** See MeasureEventDetail's `onReviewed`. */
  onReviewed: (row: MeasureEventRow, done: boolean) => void;
  onNext?: (row: MeasureEventRow) => void;
  onMarked?: (row: MeasureEventRow) => void;
};

/** The event's request - its first answer seeds the form and whether all sensor rows show. */
const useSeededRequest = (id: number, form: RatingForm) => {
  // All sensors shown, not only the first SENSOR_DISPLAY_CAP - the one source: selecting
  // a hidden sensor sets it, collapsing replaces hidden selected ones.
  const [expanded, setExpanded] = useState(false);
  const request = useDetailRequest(id, (detail) => {
    // The form shows my rating of the sensor selected first (the strongest);
    // a strongest sensor beyond the cap: all rows shown.
    const { mine, expand } = detailSeed(detail);
    if (expand) {
      setExpanded(true);
    }
    form.load(mine);
  });
  return { request, expansion: { expanded, setExpanded } };
};

/**
 * The state of MeasureEventDetail: the event's request, the rating form, the
 * selected sensors, the chart's view, a marked region and the save - with
 * their keys.
 */
export const useMeasureEventDetail = (
  id: number,
  { onReviewed, onNext, onMarked }: DetailCallbacks,
) => {
  const form = useRatingForm();
  const { request, expansion } = useSeededRequest(id, form);
  const { data, eventSensors, myReviews } = request;
  const sensors = useSensorSelection(data, myReviews, form, expansion);
  // The chart: zoomed to the event or the whole window.
  const [view, setView] = useState<ChartView>('event');
  const mark = useMarkRegion(data, eventSensors, onMarked);
  const { save, saving, canSave } = useReviewSave({
    id,
    request,
    form,
    sensors,
    onReviewed,
  });

  const goNext = () => {
    if (data) {
      onNext?.(data.index);
    }
  };

  useDetailKeys({
    activeClass: form.activeClass,
    ratings: form.ratings,
    setRatings: form.setRatings,
    setActiveClass: form.setActiveClass,
    marking: mark.marking,
    markOpen: mark.open,
    stopMarking: mark.stop,
    confirmMark: mark.confirm,
    save,
    step: sensors.step,
    goNext,
  });

  return {
    form,
    request,
    sensors,
    view,
    setView,
    mark,
    review: { save, saving, canSave },
    goNext,
  };
};

export type MeasureEventDetailState = ReturnType<typeof useMeasureEventDetail>;
