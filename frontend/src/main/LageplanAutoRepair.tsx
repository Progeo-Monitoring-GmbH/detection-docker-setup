/**
 * "Auto-Repair", the optional step 5 of the Lageplan wizard for point sensors
 * (autoRepair.ts; smartex dm has the dm-Transfer there): reads the
 * plan's MPLE lines (measure_points/auto_order), shows them over the plan and
 * as a table to review - numbers for lines whose label is unreadable, a
 * direction turned - previews the new order on the canvas (onPreview) and
 * applies it (measure_points/auto_order/apply). An mx-PEEL plan's Auto-Repair
 * runs on its own after the upload: the panel follows it
 * (measure_points/auto_order/status) and opens its review when a line needs
 * a number.
 */
import { useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Magic } from 'react-bootstrap-icons';
import { enqueueSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import PillButton from '../components/ui/kit/PillButton';
import { type AutoOrderResult, type AutoRepairStatus, orderedNames } from './autoRepair';
import { formatRelativeTime } from './dateFormat';
import AutoRepairReviewPanel from './AutoRepairReview';
import { requestReason, type MeasurePoint } from './lageplanWizardUtils';
import { useAutoRepairPoints, useAutoRepairReview, useBackgroundAutoRepair } from './useAutoRepair';
import '../components/ui/ImageCanvasStage.css';
import './LageplanAutoRepair.css';

export { STATUS_POLL_MS } from './useAutoRepair';

type Busy = 'reading' | 'storing' | null;

/** The background run's state: running, failed (nothing to review) or waiting for the review. */
const BackgroundNotice = ({
  background,
  running,
  reviewing,
}: {
  background: AutoRepairStatus | null;
  running: boolean;
  reviewing: boolean;
}) => {
  if (running) {
    return (
      <div className="lageplan-notice auto-repair-background" data-testid="auto-repair-running">
        <Spinner size="sm" animation="border" /> Auto-Repair is reading the uploaded plan in the background - its
        sensor marks become the measure points (up to half a minute).
      </div>
    );
  }
  if (background?.state === 'failed' && !reviewing) {
    return (
      <div className="lageplan-notice lageplan-notice--warning" data-testid="auto-repair-failed">
        The automatic Auto-Repair of this plan failed{background.message ? `: ${background.message}` : ''}.
      </div>
    );
  }
  if (background?.state === 'review' && reviewing) {
    return (
      <div className="lageplan-notice lageplan-notice--warning" data-testid="auto-repair-review">
        The automatic Auto-Repair needs you: {background.message}
      </div>
    );
  }
  return null;
};

/** An Auto-Repair applied before (here or by the background run): its
 * review opens again - to correct a number or a direction. */
const AppliedNotice = ({
  applied,
  disabled,
  onReopen,
}: {
  applied: AutoRepairStatus;
  disabled: boolean;
  onReopen: () => void;
}) => (
  <div className="lageplan-notice auto-repair-applied" data-testid="auto-repair-applied">
    <span>
      Auto-Repair applied{applied.at ? ` (${formatRelativeTime(applied.at)})` : ''}
      {applied.message ? `: ${applied.message}` : ''}.
    </span>
    <PillButton
      variant="ghost"
      label="Correct the lines"
      title="Open the applied review again - numbers, directions and badges as applied"
      onClick={onReopen}
      disabled={disabled}
      testId="auto-repair-reopen"
    />
  </div>
);

/** The start of an Auto-Repair - in the wizard style of the auto functions (Auto-align, ImageCanvasStage.css). */
const StartAction = ({ busy, disabled, onRead }: { busy: Busy; disabled: boolean; onRead: () => void }) => {
  const reading = busy === 'reading';
  return (
    <div className="auto-repair-actions">
      <button
        type="button"
        className="image-canvas-pill image-canvas-auto btn btn-sm"
        onClick={onRead}
        disabled={disabled}
        title="Read the MPLE lines of the plan and number the sensors along them"
        data-testid="auto-repair-start"
      >
        {reading ? (
          <span className="spinner-border spinner-border-sm me-1" aria-hidden />
        ) : (
          <Magic className="me-1" aria-hidden />
        )}
        {reading ? 'Reading the plan…' : 'Auto-Repair'}
      </button>
      <span className="auto-repair-muted">
        {reading
          ? 'Reading lines, labels and sensor marks - this takes up to half a minute…'
          : 'Reads the MPLE lines (orange, “MPLE n” at their start) and their sensor marks: the marks become the measure points, numbered line by line - MPLE 1 from its start, then MPLE 2, …'}
      </span>
    </div>
  );
};

/** Why reading or storing failed - nothing without an error. */
const ErrorNotice = ({ error }: { error: string }) =>
  error ? (
    <div className="lageplan-notice lageplan-notice--danger" role="alert" data-testid="auto-repair-error">
      {error}
    </div>
  ) : null;

/** The message after storing: how many points were placed (new ones counted
 * too) - none: only the review was saved, to finish later. */
const storedMessage = (moved: number, made: number) =>
  moved + made
    ? `${moved + made} measure point(s) placed in the MPLE order${made ? ` (${made} new)` : ''}.`
    : 'Review saved - no measure point placed yet.';

type LageplanAutoRepairProps = {
  /** The location's project id (the measure_points endpoints' location_id). */
  locationId: number | null;
  planId: number | null;
  planUrl: string | null | undefined;
  planPoints: MeasurePoint[];
  /** The location's highest sensor number - new points are numbered after it. */
  highestOrder: number;
  canEdit: boolean;
  /** The points as the canvas shows them while the new order is reviewed - null: as stored. */
  onPreview: (points: MeasurePoint[] | null) => void;
  onStored: () => void;
};

const LageplanAutoRepair = ({
  locationId,
  planId,
  planUrl,
  planPoints,
  highestOrder,
  canEdit,
  onPreview,
  onStored,
}: LageplanAutoRepairProps) => {
  const auth = useAuth();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState('');
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const review = useAutoRepairReview(planId);
  const points = useAutoRepairPoints(review, planPoints, highestOrder, onPreview);
  const { background, setBackground, running } = useBackgroundAutoRepair(
    auth,
    locationId,
    planId,
    review.startReview,
    onStored,
  );
  const { shown } = review;
  const located = locationId !== null && planId !== null;
  // Applied before, with its analysis: its review can open again.
  const applied =
    background?.state === 'applied' && background.result && background.result.lageplan_id === planId
      ? background
      : null;

  const read = () => {
    if (!located) {
      return;
    }
    setBusy('reading');
    setError('');
    void axiosConfig.perform_post(
      auth,
      '/v1/status/measure_points/auto_order/',
      { location_id: locationId, lageplan_id: planId },
      (response) => {
        review.startReview(response?.data as AutoOrderResult);
        setBusy(null);
      },
      (requestError) => {
        setError(`Could not read the plan: ${requestReason(requestError)}`);
        setBusy(null);
      },
    );
  };

  const discard = () => {
    review.clear();
    setError('');
  };

  const apply = () => {
    const { marks, places, created } = points;
    // No marks (no line numbered yet): the review alone is saved.
    if (!located || points.problem) {
      return;
    }
    setBusy('storing');
    setError('');
    void axiosConfig.perform_post(
      auth,
      '/v1/status/measure_points/auto_order/apply/',
      {
        location_id: locationId,
        lageplan_id: planId,
        marks,
        // Every point named after its mark ("<MPLE>-<POS>") - the Klemmliste finds it by that name.
        names: orderedNames(review.cables),
        // Kept with it: the review opens again for a correction (AppliedNotice).
        review: { result: shown, ...review.applied },
      },
      (response) => {
        const moved = Number(response?.data?.moved ?? places.length);
        const made = Number(response?.data?.created ?? created.length);
        enqueueSnackbar(storedMessage(moved, made), { variant: 'success' });
        setBusy(null);
        if (shown) {
          setBackground({
            lageplan_id: shown.lageplan_id,
            state: 'applied',
            at: new Date().toISOString(),
            message: storedMessage(moved, made).replace(/\.$/, ''),
            result: shown,
            review: review.applied,
          });
        }
        discard();
        onStored();
      },
      (requestError) => {
        setError(`Could not store the order: ${requestReason(requestError)}`);
        setBusy(null);
      },
    );
  };

  return (
    <div className="auto-repair" data-testid="auto-repair">
      <BackgroundNotice background={background} running={running} reviewing={shown !== null} />

      {!shown && !running && applied && (
        <AppliedNotice
          applied={applied}
          disabled={busy !== null || !canEdit}
          onReopen={() => applied.result && review.reopen(applied.result, applied.review)}
        />
      )}

      {!shown && !running && (
        <StartAction busy={busy} disabled={busy !== null || !canEdit || !located} onRead={read} />
      )}

      <ErrorNotice error={error} />

      {shown && (
        <AutoRepairReviewPanel
          shown={shown}
          review={review}
          points={points}
          planUrl={planUrl}
          planPointCount={planPoints.length}
          highlight={{ value: highlighted, set: setHighlighted }}
          apply={{ busy, canEdit, onApply: apply, onDiscard: discard }}
        />
      )}
    </div>
  );
};

export default LageplanAutoRepair;
