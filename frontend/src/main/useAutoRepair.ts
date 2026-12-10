/** The state of LageplanAutoRepair: the review of the read lines, its points and the background run. */
import { useEffect, useMemo, useState } from 'react';
import { enqueueSnackbar } from 'notistack';
import type { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { selectedRowStyle } from '../components/ui/kit/SearchableDataTable';
import { useLatestRef } from '../components/ui/useLatestRef';
import {
  autoPlaces,
  autoRepairProblem,
  autoRepairWarnings,
  freeNumbers,
  isRunning,
  joinCables,
  newPoints,
  nextOpenLine,
  openLines,
  orderedMarks,
  previewPoints,
  reviewedCables,
  separateCables,
  type AutoOrderResult,
  type AutoRepairApplied,
  type AutoRepairStatus,
  type CableEdit,
  type CableEdits,
  type ReviewedCable,
} from './autoRepair';
import type { MeasurePoint } from './lageplanWizardUtils';

/** How often the background Auto-Repair is asked for its state. */
export const STATUS_POLL_MS = 3000;

/**
 * The analysis under review (for `planId` only - another plan's answer is
 * dropped) and its edits: numbers given with the badges, lines turned,
 * rejected or joined, badges added by hand, the line selected in the table.
 */
export const useAutoRepairReview = (planId: number | null) => {
  const [result, setResult] = useState<AutoOrderResult | null>(null);
  const [edits, setEdits] = useState<CableEdits>({});
  // The line the next badge numbers, and the badges added by hand.
  const [selected, setSelected] = useState<number | null>(null);
  const [createdBadges, setCreatedBadges] = useState<number[]>([]);
  // The next line picked is joined to the selected one.
  const [connecting, setConnecting] = useState(false);

  // Another plan: the answer was for the old one.
  const shown = result && result.lageplan_id === planId ? result : null;
  const cables = useMemo(() => (shown ? reviewedCables(shown, edits) : []), [shown, edits]);
  const free = useMemo(() => (shown ? freeNumbers(shown, cables, createdBadges) : []), [shown, cables, createdBadges]);
  const selectedKeys = useMemo(() => new Set(selected == null ? [] : [selected]), [selected]);
  const rowStyles = useMemo(
    () => [selectedRowStyle<ReviewedCable, number>({ rowKey: (row) => row.index, selected: selectedKeys })],
    [selectedKeys],
  );
  // Stable: the table's cells get it through a context.
  const context = useMemo(
    () => ({
      edit: (index: number, change: CableEdit) =>
        setEdits((current) => ({ ...current, [index]: { ...current[index], ...change } })),
    }),
    [],
  );

  /** A new analysis to review: its first line without a number is picked. */
  const startReview = (answer: AutoOrderResult) => {
    setResult(answer);
    setEdits({});
    setCreatedBadges([]);
    setConnecting(false);
    setSelected(nextOpenLine(reviewedCables(answer, {}), null));
  };

  /** A line picked on the plan or in the table: selected - or, while
   * connecting, joined to the selected one. */
  const pick = (index: number) => {
    if (connecting && shown && selected != null && index !== selected) {
      const joined = joinCables(shown, edits, selected, index);
      setEdits(joined.edits);
      setSelected(joined.line);
      setConnecting(false);
      return;
    }
    setConnecting(false);
    setSelected(index);
  };

  /** The badge's number for the selected line - then on to the next line without one. */
  const assign = (number: number) => {
    if (!shown || selected == null) {
      return;
    }
    // A number makes a rejected line count again.
    const next = {
      ...edits,
      [selected]: { ...edits[selected], number, ...(edits[selected]?.rejected ? { rejected: false } : {}) },
    };
    setEdits(next);
    setSelected(nextOpenLine(reviewedCables(shown, next), selected));
  };

  /** No analysis under review any more. */
  const clear = () => {
    setResult(null);
    setEdits({});
    setSelected(null);
    setCreatedBadges([]);
    setConnecting(false);
  };

  /** An applied review again, for a correction - with the edits and badges
   * it was applied with (none: a background run applied it as read). */
  const reopen = (answer: AutoOrderResult, applied?: AutoRepairApplied | null) => {
    const appliedEdits = applied?.edits ?? {};
    setResult(answer);
    setEdits(appliedEdits);
    setCreatedBadges(applied?.created ?? []);
    setConnecting(false);
    setSelected(nextOpenLine(reviewedCables(answer, appliedEdits), null));
  };

  const selectedCable = cables.find((cable) => cable.index === selected) ?? null;

  return {
    shown,
    cables,
    free,
    selected,
    selectedCable,
    rowStyles,
    context,
    pick,
    connecting,
    /** Joining starts (the next line picked is joined to the selected one) or is called off. */
    setConnecting: (on: boolean) => setConnecting(on && selected != null),
    /** The selected line's joined pieces apart again. */
    separate: () => {
      if (selected != null) {
        setEdits((current) => separateCables(current, selected));
      }
    },
    /** The selected line rejected (no MPLE line: its number is free, its
     * marks left out) or taken back; on to the next line without a number. */
    toggleRejected: () => {
      if (!shown || !selectedCable) {
        return;
      }
      const rejected = !selectedCable.rejected;
      const next = { ...edits, [selectedCable.index]: { ...edits[selectedCable.index], rejected } };
      setEdits(next);
      setConnecting(false);
      if (rejected) {
        setSelected(nextOpenLine(reviewedCables(shown, next), selectedCable.index) ?? selectedCable.index);
      }
    },
    startReview,
    assign,
    clear,
    reopen,
    /** The edits and badges of the review - stored with its apply. */
    applied: { edits, created: createdBadges } satisfies AutoRepairApplied,
    /** The selected line without its number. */
    clearNumber: () => {
      if (selected != null) {
        context.edit(selected, { number: null });
      }
    },
    addBadges: (numbers: number[]) => setCreatedBadges((current) => [...current, ...numbers]),
  };
};

export type AutoRepairReview = ReturnType<typeof useAutoRepairReview>;

/**
 * The points of the reviewed order: the sensor marks in order, the plan's
 * points moved onto them and the new ones - shown on the canvas meanwhile
 * (onPreview), and why it can't be applied yet.
 */
export const useAutoRepairPoints = (
  { shown, cables }: Pick<AutoRepairReview, 'shown' | 'cables'>,
  planPoints: MeasurePoint[],
  highestOrder: number,
  onPreview: (points: MeasurePoint[] | null) => void,
) => {
  const marks = useMemo(() => orderedMarks(cables), [cables]);
  const places = useMemo(() => autoPlaces(planPoints, marks), [planPoints, marks]);
  const created = useMemo(() => newPoints(planPoints.length, marks, highestOrder), [planPoints, marks, highestOrder]);
  const preview = useMemo(
    () => (shown ? previewPoints(planPoints, places, created) : null),
    [shown, planPoints, places, created],
  );

  useEffect(() => {
    onPreview(preview);
  }, [preview, onPreview]);
  // Leaving the step's plan (or the wizard): the canvas shows the stored points again.
  useEffect(() => () => onPreview(null), [onPreview]);

  return {
    marks,
    places,
    created,
    problem: shown ? autoRepairProblem(cables) : null,
    /** The lines left out for now: no number yet. */
    open: shown ? openLines(cables).length : 0,
    warnings: shown ? autoRepairWarnings(shown, cables, planPoints.length) : [],
  };
};

/** The message once a background run placed the points. */
const placedMessage = (status: AutoRepairStatus) => {
  const placed = status.placed;
  return `Auto-Repair: ${placed ? placed.moved + placed.created : 0} measure point(s) placed on the plan's marks.`;
};

/**
 * The Auto-Repair an mx-PEEL upload started in the background: followed
 * until it is done - placed (the points reload, onStored) or left for the
 * review (onReview).
 */
export const useBackgroundAutoRepair = (
  auth: ReturnType<typeof useAuth>,
  locationId: number | null,
  planId: number | null,
  onReview: (result: AutoOrderResult) => void,
  onStored: () => void,
) => {
  const [background, setBackground] = useState<AutoRepairStatus | null>(null);
  const onStoredRef = useLatestRef(onStored);
  const onReviewRef = useLatestRef(onReview);
  useEffect(() => {
    if (locationId === null || planId === null) {
      return undefined;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wasRunning = false;
    const onStatus = (status: AutoRepairStatus | null) => {
      setBackground(status);
      if (isRunning(status)) {
        wasRunning = true;
        timer = setTimeout(ask, STATUS_POLL_MS);
        return;
      }
      if (status?.state === 'review' && status.result) {
        onReviewRef.current(status.result);
      }
      if (status?.state === 'applied' && wasRunning) {
        enqueueSnackbar(placedMessage(status), { variant: 'success' });
        onStoredRef.current();
      }
    };
    const ask = () => {
      void axiosConfig.perform_get(
        auth,
        `/v1/status/measure_points/auto_order/status/?location_id=${locationId}&lageplan_id=${planId}`,
        (response) => {
          if (!cancelled) {
            onStatus((response?.data ?? null) as AutoRepairStatus | null);
          }
        },
        () => undefined,
      );
    };
    ask();
    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
    // The plan's own run - asked once per plan (and while it runs).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId, planId]);
  return { background, setBackground, running: isRunning(background) };
};
