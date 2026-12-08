/**
 * "Repair order" of ImageCanvasStage (sensorOrderRepair.ts): on / off, the
 * tool, the list of actions (undo drops the last), what the mouse is doing
 * and storing (measure_points/reorder). While it is on, its keys (A C L S Z
 * Esc) are the canvas' only ones - useHeldKey is switched off.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AuthContextType } from '../../../hooks/CoreAuthProvider';
import { postReorder } from './imageCanvasApi';
import { useLatestRef } from './useLatestRef';
import type { AlignmentValues, ImagePoint, MarkerItem, PlanImage, PointTransform } from './imageCanvasGeometry';
import {
  klemmlisteOf,
  LINE_SNAP,
  lineVerdict,
  openLines,
  pointsInArea,
  pointsOnLine,
  repairPointsOf,
  repairProblem,
  REPAIR_TOOL_KEYS,
  reorderPayload,
  replayRepair,
  type AreaOp,
  type RepairAction,
  type RepairTool,
} from './sensorOrderRepair';
import { isTypingTarget } from './keys';

/** The modifiers of a drag: Shift adds an area, Alt / Ctrl takes points out. */
export const areaOpOf = (event: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): AreaOp =>
  event.shiftKey ? 'add' : event.altKey || event.ctrlKey || event.metaKey ? 'remove' : 'new';

type RepairInput = {
  auth: AuthContextType;
  locationId?: number;
  /** The measure points as stored (numbers, names) and as shown. */
  items: MarkerItem[];
  shownItems: MarkerItem[];
  alignment: AlignmentValues;
  image: PlanImage | null;
  transform: PointTransform | null;
  /** Canvas units per screen pixel. */
  px: number;
  onStored?: (response: Record<string, unknown>) => void;
};

/** The repair's actions replayed: the numbers, the Klemmliste and how each line fits it. */
const useRepairResult = (items: MarkerItem[], actions: RepairAction[]) => {
  const points = useMemo(() => repairPointsOf(items), [items]);
  const result = useMemo(() => replayRepair(actions, points), [actions, points]);
  const klemmliste = useMemo(() => (result.total ? klemmlisteOf(points, result.pool) : null), [points, result]);
  const verdicts = useMemo(
    () =>
      klemmliste
        ? result.lines.map((ids) => lineVerdict(ids.map((id) => result.numbers.get(id) ?? 0), klemmliste))
        : [],
    [klemmliste, result],
  );
  const open = klemmliste ? openLines(result, klemmliste, verdicts) : [];

  /** The area points without a number yet - what a line / click can still take. */
  const unnumbered = useMemo(
    () => new Set([...result.area].filter((id) => !result.numbers.has(id))),
    [result],
  );
  return { points, result, klemmliste, verdicts, open, unnumbered };
};

type RepairResult = ReturnType<typeof useRepairResult>;

/** The line being drawn (its first click to the mouse): the points it would take and how they'd fit. */
const useLinePreview = (
  { shownItems, transform, px }: RepairInput,
  { drawing, lineStart, mouse }: { drawing: boolean; lineStart: ImagePoint | null; mouse: ImagePoint | null },
  { result, klemmliste, unnumbered }: RepairResult,
) => {
  const preview = useMemo(
    () =>
      drawing && lineStart && mouse && transform
        ? pointsOnLine(shownItems, unnumbered, lineStart, mouse, transform, LINE_SNAP * px)
        : [],
    [drawing, lineStart, mouse, transform, shownItems, unnumbered, px],
  );
  const previewVerdict = useMemo(() => {
    if (!klemmliste || !preview.length) {
      return null;
    }
    // The numbers the line would hand out: the free ones of the pool, in order.
    const held = new Set(result.numbers.values());
    const numbers = result.pool.filter((order) => !held.has(order)).slice(0, preview.length);
    return numbers.length === preview.length ? lineVerdict(numbers, klemmliste) : null;
  }, [klemmliste, preview, result]);
  return { preview, previewVerdict };
};

type AreaDrag = { from: ImagePoint; to: ImagePoint; op: AreaOp };

/**
 * An area being dragged (image pixels) - the ref at once (the window's mouse
 * may move before the next render), the state for drawing.
 */
const useAreaDrag = () => {
  const [areaDrag, setAreaDragState] = useState<AreaDrag | null>(null);
  const areaDragRef = useRef<AreaDrag | null>(null);
  const setAreaDrag = (drag: AreaDrag | null) => {
    areaDragRef.current = drag;
    setAreaDragState(drag);
  };
  return {
    areaDrag,
    setAreaDrag,
    startArea: (at: ImagePoint, op: AreaOp) => setAreaDrag({ from: at, to: at, op }),
    extendArea: (at: ImagePoint) => {
      if (areaDragRef.current) {
        setAreaDrag({ ...areaDragRef.current, to: at });
      }
    },
    /** Ends the drag - the area it covered, if one was being dragged. */
    takeArea: () => {
      const drag = areaDragRef.current;
      setAreaDrag(null);
      return drag;
    },
    /** An area is being dragged (the window's mouse extends it). */
    draggingArea: () => areaDragRef.current != null,
  };
};

/** The repair's keys while it is on: Z undoes, Esc drops what is pending, the tool keys pick. */
const useRepairKeys = (
  active: boolean,
  handlers: {
    pickTool: (tool: RepairTool) => void;
    undo: () => void;
    /** Esc: the pending line / swap and the area being dragged. */
    cancel: () => void;
  },
) => {
  const keyRef = useLatestRef(handlers);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        keyRef.current.undo();
      } else if (key === 'escape') {
        keyRef.current.cancel();
      } else if (!event.ctrlKey && !event.metaKey && REPAIR_TOOL_KEYS[key]) {
        keyRef.current.pickTool(REPAIR_TOOL_KEYS[key]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, keyRef]);
};

/** The repair's state: on / off, the tool, the actions and what is pending (a line, a swap). */
const useRepairState = () => {
  const [active, setActive] = useState(false);
  const [tool, setTool] = useState<RepairTool>('area');
  const [actions, setActions] = useState<RepairAction[]>([]);
  // A line's first click and the mouse (normalized), the first point of a swap (id).
  const [lineStart, setLineStart] = useState<ImagePoint | null>(null);
  const [mouse, setMouse] = useState<ImagePoint | null>(null);
  const [swapFirst, setSwapFirst] = useState<number | null>(null);
  const push = (action: RepairAction) => setActions((current) => [...current, action]);
  const clearPending = () => {
    setLineStart(null);
    setSwapFirst(null);
  };
  const undo = () => {
    clearPending();
    setActions((current) => current.slice(0, -1));
  };
  const pickTool = (next: RepairTool) => {
    clearPending();
    setTool(next);
  };
  return {
    active,
    setActive,
    tool,
    setTool,
    actions,
    setActions,
    lineStart,
    setLineStart,
    mouse,
    setMouse,
    swapFirst,
    setSwapFirst,
    push,
    clearPending,
    undo,
    pickTool,
  };
};

type RepairState = ReturnType<typeof useRepairState>;

/** The area let go: its points become an action - a new selection goes on with its lines. */
const finishAreaDrag = (drag: AreaDrag | null, input: RepairInput, state: RepairState) => {
  const { image } = input;
  if (!drag || !image) {
    return;
  }
  const box: [ImagePoint, ImagePoint] = [drag.from, drag.to];
  const ids = pointsInArea(input.shownItems, box, input.alignment, image);
  if (!ids.length) {
    return;
  }
  state.push({ type: 'area', op: drag.op, box, ids });
  // A new selection goes on with its lines.
  if (drag.op === 'new') {
    state.setTool('line');
  }
};

/** A click of the line tool: the first starts the line, the second hands out its numbers. */
const lineClick = (
  point: ImagePoint | null,
  state: RepairState,
  result: RepairResult['result'],
  preview: number[],
) => {
  if (!point || !result.total) {
    return;
  }
  if (!state.lineStart) {
    state.setLineStart(point);
  } else {
    if (preview.length) {
      state.push({ type: 'assign', how: 'line', ids: preview });
    }
    state.setLineStart(null);
  }
};

/** A click on the plan: `index` the point under the mouse (into items), `at` normalized. */
const repairClick = (
  { items, state, analysis, preview }: { items: MarkerItem[]; state: RepairState; analysis: RepairResult; preview: number[] },
  index: number | null,
  at: ImagePoint | null,
) => {
  const { tool, swapFirst, push } = state;
  const id = index != null ? Number(items[index]?.point.id) : null;
  if (tool === 'click' && id != null && analysis.unnumbered.has(id)) {
    push({ type: 'assign', how: 'click', ids: [id] });
  } else if (tool === 'swap' && id != null) {
    if (swapFirst == null) {
      state.setSwapFirst(id);
    } else if (swapFirst !== id) {
      push({ type: 'swap', a: swapFirst, b: id });
      state.setSwapFirst(null);
    }
  } else if (tool === 'line') {
    // A click on a point starts / ends the line right on it.
    lineClick(index != null && items[index] ? items[index].start : at, state, analysis.result, preview);
  }
};

/** Storing the repaired numbers (measure_points/reorder) - refused while it has a problem. */
const useRepairStore = (input: RepairInput, analysis: RepairResult, actions: RepairAction[], onStored: (answer: Record<string, unknown>) => void) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { result, points } = analysis;
  const problem = result.total || actions.length ? repairProblem(result, points) : null;
  const store = () => {
    if (input.locationId == null || problem) {
      return;
    }
    setBusy(true);
    setError('');
    postReorder(
      input.auth,
      input.locationId,
      reorderPayload(result, points),
      (answer) => {
        setBusy(false);
        onStored(answer);
      },
      (message) => {
        setBusy(false);
        setError(message);
      },
    );
  };
  return { problem, store, busy, error, setError };
};

export const useSensorOrderRepair = (input: RepairInput) => {
  const state = useRepairState();
  const { active, tool, actions, lineStart } = state;
  const area = useAreaDrag();
  const analysis = useRepairResult(input.items, actions);
  const { preview, previewVerdict } = useLinePreview(
    input,
    { drawing: active && tool === 'line', lineStart, mouse: state.mouse },
    analysis,
  );
  const { setError, ...storing } = useRepairStore(input, analysis, actions, (answer) => {
    reset();
    state.setActive(false);
    input.onStored?.(answer);
  });

  // A declaration (hoisted): the store's callback above calls it after a save.
  function reset() {
    state.setActions([]);
    state.clearPending();
    area.setAreaDrag(null);
    state.setTool('area');
    setError('');
  }
  const cancelPending = () => {
    state.clearPending();
    area.setAreaDrag(null);
  };
  useRepairKeys(active, { pickTool: state.pickTool, undo: state.undo, cancel: cancelPending });

  return {
    active,
    start: () => {
      reset();
      state.setActive(true);
    },
    leave: () => {
      reset();
      state.setActive(false);
    },
    tool,
    pickTool: state.pickTool,
    actions,
    undo: state.undo,
    result: analysis.result,
    klemmliste: analysis.klemmliste,
    verdicts: analysis.verdicts,
    open: analysis.open,
    preview,
    previewVerdict,
    lineStart,
    mouse: state.mouse,
    setMouse: state.setMouse,
    swapFirst: state.swapFirst,
    areaDrag: area.areaDrag,
    startArea: area.startArea,
    extendArea: area.extendArea,
    finishArea: () => finishAreaDrag(area.takeArea(), input, state),
    draggingArea: area.draggingArea,
    click: (index: number | null, at: ImagePoint | null) =>
      repairClick({ items: input.items, state, analysis, preview }, index, at),
    ...storing,
  };
};

export type SensorOrderRepair = ReturnType<typeof useSensorOrderRepair>;
