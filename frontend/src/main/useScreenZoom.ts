import {
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { useZoomWheel } from '../components/ui/wheelZoom';
import { LENS_ZOOM } from './StitchedLens';

/** The point of a part kept under the pointer while the parts zoom: the part and the pointer's place on it (0..1). */
type Anchor = {
  index: string;
  fx: number;
  fy: number;
  clientX: number;
  clientY: number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** One wheel turn's factor - a mouse wheel's notch ~15 %, a trackpad pinch's small steps smoothly. */
export const wheelFactorOf = (deltaY: number) =>
  clamp(Math.exp(-deltaY * 0.0015), 0.8, 1.25);

const anchorOf = (event: WheelEvent): Anchor | null => {
  const part = (event.target as Element | null)?.closest?.<HTMLElement>(
    '[data-slice-index]',
  );
  if (!part) {
    return null;
  }
  const rect = part.getBoundingClientRect();
  return {
    index: part.dataset.sliceIndex ?? '',
    fx: (event.clientX - rect.left) / rect.width,
    fy: (event.clientY - rect.top) / rect.height,
    clientX: event.clientX,
    clientY: event.clientY,
  };
};

/** Scrolls the parts' strip and the dialog so the anchored point is under the pointer again. */
const keepAnchor = (element: HTMLElement, anchor: Anchor) => {
  const part = element.querySelector<HTMLElement>(
    `[data-slice-index="${anchor.index}"]`,
  );
  if (!part) {
    return;
  }
  const rect = part.getBoundingClientRect();
  const strip = element.querySelector<HTMLElement>('.stitched');
  const dialog = element.closest<HTMLElement>('.modal-body');
  if (strip) {
    strip.scrollLeft += rect.left + anchor.fx * rect.width - anchor.clientX;
  }
  if (dialog) {
    dialog.scrollTop += rect.top + anchor.fy * rect.height - anchor.clientY;
  }
};

/**
 * Ctrl (or ⌘) + wheel over the editor's screenshot (`element`): with the
 * lens on its magnification, else the parts' size - the point under the
 * pointer stays where it is. The plain wheel scrolls the dialog, without a
 * hint over the screenshot (scrolling is how it is read).
 */
export const useScreenZoom = ({
  element,
  partHeight,
  setPartHeight,
  minPartHeight,
  maxPartHeight,
  lens,
  setLens,
}: {
  element: HTMLDivElement | null;
  partHeight: number;
  setPartHeight: Dispatch<SetStateAction<number>>;
  minPartHeight: number;
  maxPartHeight: number;
  lens: number | null;
  setLens: Dispatch<SetStateAction<number | null>>;
}) => {
  const ref = useMemo(() => ({ current: element }), [element]);
  const anchorRef = useRef<Anchor | null>(null);
  useZoomWheel(ref, (event) => {
    const factor = wheelFactorOf(event.deltaY);
    if (lens !== null) {
      setLens((current) =>
        current === null
          ? null
          : clamp(current * factor, LENS_ZOOM.min, LENS_ZOOM.max),
      );
      return;
    }
    const next = Math.round(
      clamp(partHeight * factor, minPartHeight, maxPartHeight),
    );
    // At the end of the range nothing moves - and no anchor is left for the slider's next change.
    if (next !== partHeight) {
      anchorRef.current = anchorOf(event);
      setPartHeight(next);
    }
  });
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (anchor && element) {
      keepAnchor(element, anchor);
    }
  }, [partHeight, element]);
};
