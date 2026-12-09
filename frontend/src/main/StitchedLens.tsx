import {
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { ScreenImage, Slice } from './screenReview';

/** The lens on screen (px): a square, the magnified point in its middle - as .stitched-lens in StitchedScreenshot.css. */
const LENS_SIZE = 240;
/** On touch the lens stands this far above the finger - not under it. */
const TOUCH_OFFSET = LENS_SIZE / 2 + 40;

/** Magnification of the lens over the shown parts: from, to, at first (Ctrl + wheel changes it). */
export const LENS_ZOOM = { min: 1.5, max: 8, initial: 3 };

/** Where the lens looks: the pointer on screen and its point of the image (image px, not rounded). */
export type LensPoint = {
  clientX: number;
  clientY: number;
  x: number;
  y: number;
  touch: boolean;
};

/**
 * The image point under the pointer - on whichever part it is (a finger's
 * events keep going to the part it went down on, so not by event.target).
 * null between the parts.
 */
const lensPointOf = (
  root: HTMLElement,
  event: ReactPointerEvent<HTMLElement>,
  slices: Slice[],
  scale: number,
): LensPoint | null => {
  const hit =
    document.elementFromPoint?.(event.clientX, event.clientY) ??
    (event.target as Element | null);
  const element = hit?.closest?.<HTMLElement>('[data-slice-index]');
  const slice = element ? slices[Number(element.dataset.sliceIndex)] : undefined;
  if (!element || !slice || !root.contains(element)) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  return {
    clientX: event.clientX,
    clientY: event.clientY,
    // The image starts inside the part's frame (its border).
    x: (event.clientX - rect.left - element.clientLeft) / scale,
    y: slice.top + (event.clientY - rect.top - element.clientTop) / scale,
    touch: event.pointerType === 'touch',
  };
};

/**
 * The lens over a StitchedScreenshot's parts while `zoom` (its
 * magnification; null: off): the point it shows and the pointer handlers
 * of the parts' root. The mouse shows it while over a part, a finger while
 * it touches one.
 */
export const useStitchedLens = (
  zoom: number | null,
  slices: Slice[],
  scale: number,
) => {
  const [point, setPoint] = useState<LensPoint | null>(null);
  if (zoom === null) {
    if (point !== null) {
      setPoint(null);
    }
    return { point: null, handlers: {} };
  }
  const track = (event: ReactPointerEvent<HTMLElement>) =>
    setPoint(lensPointOf(event.currentTarget, event, slices, scale));
  const hide = () => setPoint(null);
  return {
    point,
    handlers: {
      onPointerDown: track,
      onPointerMove: track,
      onPointerLeave: hide,
      onPointerCancel: hide,
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.pointerType === 'touch') {
          hide();
        }
      },
    },
  };
};

/**
 * The lens: the screenshot `zoom` times larger than the parts around
 * `point`, with the notes (`children`, drawn at the lens' scale) over it -
 * across the parts' cuts, as the page really is. Its magnification in the
 * corner.
 */
export const StitchedLens = ({
  point,
  src,
  image,
  scale,
  zoom,
  children,
}: {
  point: LensPoint | null;
  src: string | null;
  image: ScreenImage;
  /** Screen px per image px of the parts. */
  scale: number;
  zoom: number | null;
  /** The notes at the lens' scale (screen px per image px). */
  children: (lensScale: number) => ReactNode;
}) => {
  const { i18n } = useTranslation();
  if (!point || !src || zoom === null) {
    return null;
  }
  const lensScale = scale * zoom;
  const half = LENS_SIZE / 2;
  const top = point.touch
    ? Math.max(4, point.clientY - half - TOUCH_OFFSET)
    : point.clientY - half;
  const span = LENS_SIZE / lensScale;
  return (
    <div
      className="stitched-lens"
      style={{
        left: point.clientX - half,
        top,
        backgroundImage: `url(${src})`,
        backgroundSize: `${image.width * lensScale}px ${image.height * lensScale}px`,
        backgroundPosition: `${half - point.x * lensScale}px ${half - point.y * lensScale}px`,
      }}
      aria-hidden="true"
      data-testid="stitched-lens"
    >
      <svg
        className="stitched-overlay"
        viewBox={`${point.x - span / 2} ${point.y - span / 2} ${span} ${span}`}
      >
        {children(lensScale)}
      </svg>
      <span className="stitched-lens-zoom">
        {new Intl.NumberFormat(i18n.language, {
          maximumFractionDigits: 1,
        }).format(zoom)}
        ×
      </span>
    </div>
  );
};
