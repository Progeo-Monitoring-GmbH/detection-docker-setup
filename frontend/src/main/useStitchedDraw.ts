import {
  useEffect,
  useRef,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  MIN_DRAG,
  areaBetween,
  imagePointOf,
  type DraftShape,
  type ScreenImage,
  type Slice,
} from './screenReview';
import { useLatestRef } from '../components/ui/useLatestRef';

type Point = { x: number; y: number };

const shapeOf = (
  tool: 'arrow' | 'area',
  start: Point,
  end: Point,
): DraftShape =>
  tool === 'arrow'
    ? {
        kind: 'arrow',
        geometry: { x1: start.x, y1: start.y, x2: end.x, y2: end.y },
      }
    : { kind: 'area', geometry: areaBetween(start, end) };

type Drag = { start: Point; end: Point };

type DrawProps = {
  tool: 'arrow' | 'area' | null;
  onDraft?: (shape: DraftShape | null, done: boolean) => void;
  image: ScreenImage;
  slices: Slice[];
  sliceHeight: number;
  scale: number;
};

// The point of the image under the pointer - on whichever part (inside `root`) it is.
const pointOnParts = (
  root: HTMLElement | null,
  slices: Slice[],
  imageWidth: number,
  clientX: number,
  clientY: number,
): Point | null => {
  const element = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>('[data-slice-index]');
  if (!element || !root?.contains(element)) {
    return null;
  }
  const slice = slices[Number(element.dataset.sliceIndex)];
  return slice
    ? imagePointOf(
        slice,
        element.getBoundingClientRect(),
        imageWidth,
        clientX,
        clientY,
      )
    : null;
};

// While drawing: the pointer anywhere (also over other parts) and its release.
const useDragTracking = (
  { tool, onDraft, image, sliceHeight, scale }: Omit<DrawProps, 'slices'>,
  dragRef: MutableRefObject<Drag | null>,
  pointAt: (clientX: number, clientY: number) => Point | null,
) => {
  const onDraftRef = useLatestRef(onDraft);
  useEffect(() => {
    if (!tool) {
      return undefined;
    }
    const move = (event: PointerEvent) => {
      const drag = dragRef.current;
      const point = drag ? pointAt(event.clientX, event.clientY) : null;
      if (drag && point) {
        drag.end = point;
        onDraftRef.current?.(shapeOf(tool, drag.start, point), false);
      }
    };
    const up = () => {
      const drag = dragRef.current;
      if (!drag) {
        return;
      }
      dragRef.current = null;
      const length = Math.hypot(
        drag.end.x - drag.start.x,
        drag.end.y - drag.start.y,
      );
      onDraftRef.current?.(
        length * scale < MIN_DRAG ? null : shapeOf(tool, drag.start, drag.end),
        true,
      );
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    // pointAt reads the current slices through its closure - renewed with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, scale, image.width, image.height, sliceHeight]);
};

/**
 * Drawing a new shape over the parts of a StitchedScreenshot: it starts on a
 * part (`startDrag`) and may run over several parts. Returns the ref of the
 * root element that holds the parts.
 */
export const useStitchedDraw = (props: DrawProps) => {
  const { tool, onDraft, image, slices } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const startDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    slice: Slice,
  ) => {
    if (!tool || !onDraft || event.button !== 0) {
      return;
    }
    event.preventDefault();
    const start = imagePointOf(
      slice,
      event.currentTarget.getBoundingClientRect(),
      image.width,
      event.clientX,
      event.clientY,
    );
    dragRef.current = { start, end: start };
    onDraft(shapeOf(tool, start, start), false);
  };

  useDragTracking(props, dragRef, (clientX, clientY) =>
    pointOnParts(rootRef.current, slices, image.width, clientX, clientY),
  );

  return { rootRef, startDrag };
};
