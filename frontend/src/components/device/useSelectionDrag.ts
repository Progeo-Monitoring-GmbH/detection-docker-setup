/**
 * The selected time span of the frame slider (FrameSlider) as a band on its
 * strip: dragged it moves, its edges resize it, a drag on the empty strip
 * draws a new one; ←/→ move the focused band by a frame, Shift + ←/→ its end.
 */
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from 'react';
import { alarmPosition, draggedSelection, type SelectionDrag, type TimeSpan } from './frameSliderMath';

type Band = { left: number; right: number };

/** The pointer's place on the strip (0..1) - 0 without one. */
const fractionOf = (strip: HTMLElement | null, clientX: number) => {
  const rect = strip?.getBoundingClientRect();
  return rect && rect.width > 0 ? Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1) : 0;
};

/** The drag starting at `start` (0..1) in `mode` - on the band `at`, else a new one. */
const dragFrom = (mode: SelectionDrag['mode'], at: Band | null, clientX: number, start: number): SelectionDrag => ({
  mode: at ? mode : 'create',
  startX: clientX,
  left: at?.left ?? start,
  right: at?.right ?? start,
});

/** The band after ←/→ (Shift: its end) - one frame (`step`) further; null for another key. */
const keyedBand = (event: ReactKeyboardEvent, at: Band, step: number) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
    return null;
  }
  const delta = (event.key === 'ArrowLeft' ? -1 : 1) * step;
  return draggedSelection({ mode: event.shiftKey ? 'end' : 'move', ...at }, delta, step);
};

/** The strip follows the pointer even off it while dragging. */
const capturePointer = (strip: HTMLElement | null, pointerId: number) => {
  try {
    strip?.setPointerCapture(pointerId);
  } catch {
    // jsdom / old browsers: the drag still works while over the strip.
  }
};

type SelectionDragOptions = {
  /** Unix seconds of the frames, oldest first. */
  timestamps: number[];
  /** The time (ms) at a place on the track (0..1). */
  timeAt: (fraction: number) => number;
  selection?: TimeSpan | null;
  onSelectionChange?: (selection: TimeSpan) => void;
  disabled: boolean;
};

export const useSelectionDrag = ({
  timestamps,
  timeAt,
  selection,
  onSelectionChange,
  disabled,
}: SelectionDragOptions) => {
  const count = timestamps.length;
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [selectionDrag, setSelectionDrag] = useState<SelectionDrag | null>(null);
  // The selection while it is dragged (0..1) - reported when it is let go.
  const [draggedAt, setDraggedAt] = useState<Band | null>(null);
  const selectionAt =
    draggedAt ?? (selection ? alarmPosition(timestamps, { key: 'selection', label: '', ...selection }) : null);
  // A band is at least a frame wide.
  const minSelection = count > 1 ? 1 / (count - 1) : 1;
  const spanOf = (at: Band): TimeSpan => ({ from: timeAt(at.left), to: timeAt(at.right) });

  const start = (event: ReactPointerEvent<HTMLElement>, mode: SelectionDrag['mode']) => {
    if (!onSelectionChange || count < 2 || disabled) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const at = mode === 'create' ? null : selectionAt;
    const begin = fractionOf(stripRef.current, event.clientX);
    setSelectionDrag(dragFrom(mode, at, event.clientX, begin));
    setDraggedAt(at ?? { left: begin, right: begin });
    capturePointer(stripRef.current, event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectionDrag) {
      return;
    }
    const width = stripRef.current?.getBoundingClientRect().width || 1;
    setDraggedAt(draggedSelection(selectionDrag, (event.clientX - selectionDrag.startX) / width, minSelection));
  };
  const end = () => {
    // A mere click on the empty strip draws nothing.
    if (selectionDrag && draggedAt && draggedAt.right - draggedAt.left >= minSelection / 2) {
      onSelectionChange?.(spanOf(draggedAt));
    }
    setSelectionDrag(null);
    setDraggedAt(null);
  };
  // ←/→ move the focused band by a frame, Shift + ←/→ its end.
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const moved = selectionAt ? keyedBand(event, selectionAt, minSelection) : null;
    if (!moved) {
      return;
    }
    event.preventDefault();
    onSelectionChange?.(spanOf(moved));
  };

  return { stripRef, selectionAt, dragging: selectionDrag != null, start, move, end, onKey };
};
