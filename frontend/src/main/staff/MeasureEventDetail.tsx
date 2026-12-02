import { useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import MeasureEventChart from './MeasureEventChart';
import MeasureEventKpis from './MeasureEventKpis';
import MeasureEventMinimap from './MeasureEventMinimap';
import MeasureEventSensorGrid from './MeasureEventSensorGrid';
import {
  DetailActions,
  DetailHead,
  EventScores,
  MarkPanel,
  OtherReviews,
  RateTarget,
  RatingGrid,
} from './MeasureEventDetailParts';
import {
  useDetailRequest,
  useMarkRegion,
  useRatingForm,
  useReviewSave,
  useSensorSelection,
  type MarkRegion,
  type SensorSelection,
} from './measureEventDetailHooks';
import { useDetailKeys } from './measureEventDetailKeys';
import { detailSeed } from './measureEventDetailSelection';
import {
  sensorLines,
  viewSpan,
  type ChartView,
  type MeasureEventDetail as MeasureEventDetailData,
  type MeasureEventRow,
} from './measureEvents';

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
  const form = useRatingForm();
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
  const { data, loading, eventSensors, myReviews, rated } = request;
  const sensors = useSensorSelection(data, myReviews, form, {
    expanded,
    setExpanded,
  });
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
  const selected = sensors.selection.sensors;
  // A manual event is complete: the reviewer set its end.
  const complete = event.complete || event.origin === 'manual';

  return (
    <div className="me-detail" data-testid="measure-events-detail-body">
      <DetailHead index={index} event={event} />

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
        selected={selected}
        onSelect={sensors.select}
      />

      <EventCharts
        detail={data}
        view={view}
        onViewChange={setView}
        sensors={sensors}
        rated={rated}
        mark={mark}
      />

      <EventScores scores={event.scores} />

      <div
        className="me-review-count"
        data-testid="measure-events-review-count"
      >
        <b>{t('me_review_count', { count: index.review_count })}</b>
      </div>

      <RateTarget
        selected={selected}
        ratedCount={rated.length}
        total={eventSensors.length}
      />
      <RatingGrid
        value={form.ratings}
        onChange={form.setRatings}
        activeClass={form.activeClass}
        onActiveClassChange={form.setActiveClass}
      />
      <Form.Control
        as="textarea"
        rows={2}
        className="me-comment"
        value={form.comment}
        maxLength={2000}
        placeholder={t('me_comment')}
        aria-label={t('me_comment')}
        onChange={(changed) => form.setComment(changed.target.value)}
        data-testid="measure-events-comment"
      />
      <DetailActions
        canSave={canSave}
        saving={saving}
        onSave={save}
        onNext={onNext && goNext}
      />

      <OtherReviews
        reviews={reviews}
        myReviewCount={myReviews.length}
        reviewCount={index.review_count}
      />
    </div>
  );
};

type EventChartsProps = {
  detail: MeasureEventDetailData;
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  sensors: SensorSelection;
  /** The sensors I rated (a check mark). */
  rated: number[];
  mark: MarkRegion;
};

/** The combined chart, the marked region's panel and the minis - only with an onset and a peak. */
const EventCharts = ({
  detail: { event, series },
  view,
  onViewChange,
  sensors,
  rated,
  mark,
}: EventChartsProps) => {
  if (!event.onset_at || !event.peak_at) {
    return null;
  }
  const marks = {
    onsetAt: event.onset_at,
    peakAt: event.peak_at,
    endAt: event.end_at,
  };
  return (
    <>
      <MeasureEventChart
        series={series}
        rows={sensors.rows}
        marks={marks}
        selection={{
          sensors: sensors.selection.sensors,
          focus: sensors.selection.focus,
          pinned: sensors.pinned,
          onSelect: sensors.select,
          onUnpin: sensors.unpin,
        }}
        rated={rated}
        view={view}
        onViewChange={onViewChange}
        region={{
          marking: mark.marking,
          onMarkingChange: mark.changeMarking,
          draft: mark.draft,
          onMark: mark.setDraft,
        }}
      />
      {mark.open && mark.draft && (
        <MarkPanel
          range={mark.draft}
          sensors={mark.sensors}
          onSensorsChange={mark.setSensors}
          available={series.available_sensors}
          saving={mark.saving}
          onConfirm={mark.confirm}
          onCancel={mark.stop}
        />
      )}
      <MeasureEventSensorGrid
        series={series}
        rows={sensors.rows}
        marks={marks}
        selected={sensors.selection.sensors}
        rated={rated}
        onSelect={sensors.select}
        visibleRange={viewSpan(
          view,
          series.times,
          marks.onsetAt,
          marks.peakAt,
          marks.endAt,
        )}
      />
    </>
  );
};

export default MeasureEventDetail;
