import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { announceKey } from '../components/ui/KeyHints';
import { useSwipeNavigation } from '../components/ui/useDirectionalNavigation';
import {
  sliceHeightOf,
  slicesOf,
  stepCursor,
  type CursorMove,
  type ScreenImage,
} from './screenReview';

/* The keyboard / swipe cursor of the screenshot review's gallery (ScreenReviewView.tsx) and the opened screenshot. */

type Cursor = {
  file: string | null;
  part: number;
  index: number;
};
type SetCursor = Dispatch<SetStateAction<Cursor>>;
type CursorPlace = { index: number; part: number };

/** The number of parts of the screenshot at `index` (none there: 0). */
const partCount = (images: ScreenImage[], index: number) => {
  const image = images[index];
  return image ? slicesOf(image.height, sliceHeightOf(image)).length : 0;
};

/**
 * The cursor's screenshot in the filtered list - gone from it: the one
 * now at its place, from its first part.
 */
const placeOfCursor = (images: ScreenImage[], cursor: Cursor): CursorPlace => {
  const foundIndex = images.findIndex((image) => image.file === cursor.file);
  const index =
    foundIndex >= 0
      ? foundIndex
      : Math.max(Math.min(cursor.index, images.length - 1), 0);
  const part =
    foundIndex >= 0
      ? Math.min(cursor.part, Math.max(partCount(images, index) - 1, 0))
      : 0;
  return { index, part };
};

/**
 * Scrolls the cursor's part into view after a move (keys, swipes) - not when
 * the page just shows it. Set the returned flag to ask for it.
 */
const useScrollToCursor = (
  galleryRef: RefObject<HTMLDivElement | null>,
  currentImage: ScreenImage | null,
  cursorPart: number,
) => {
  const scrollToCursorRef = useRef(false);
  useEffect(() => {
    if (!scrollToCursorRef.current || !currentImage) {
      return;
    }
    scrollToCursorRef.current = false;
    const selector = `[data-testid="screen-card"][data-test-key="${CSS.escape(currentImage.file)}"] [data-part-index="${cursorPart}"]`;
    galleryRef.current?.querySelector(selector)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
  });
  return scrollToCursorRef;
};

/**
 * The opened screenshot is the cursor's too - paging in it moves the
 * cursor, the gallery stands there once it is closed.
 */
const useOpenedScreenshot = (
  images: ScreenImage[],
  cursor: Cursor,
  setCursor: SetCursor,
  scrollToCursorRef: RefObject<boolean>,
) => {
  const [openFile, setOpenFile] = useState<string | null>(null);

  const openAt = (index: number) => {
    const image = images[index];
    if (!image) {
      return;
    }
    setCursor((current) => ({
      file: image.file,
      part: current.file === image.file ? current.part : 0,
      index,
    }));
    setOpenFile(image.file);
  };
  const openIndex = images.findIndex((image) => image.file === openFile);
  // Gone from the list (e.g. its last comment deleted under "Only
  // commented"): on from the one now at its place.
  const stepTarget = (step: -1 | 1) => {
    if (openIndex >= 0) {
      return openIndex + step;
    }
    return step > 0 ? cursor.index : cursor.index - 1;
  };
  const stepOpen = (step: -1 | 1) => {
    scrollToCursorRef.current = true;
    openAt(stepTarget(step));
  };
  const canStep = (step: -1 | 1) => images[stepTarget(step)] != null;

  return {
    openFile,
    closeOpen: () => setOpenFile(null),
    openAt,
    openIndex,
    stepOpen,
    canStep,
  };
};

/** Moving the cursor by keys (`move`, returned) and by swipes while `swipeActive`. */
const useCursorMoves = (
  galleryRef: RefObject<HTMLDivElement | null>,
  images: ScreenImage[],
  place: CursorPlace,
  moveTo: (next: CursorPlace) => void,
  swipeActive: boolean,
) => {
  const partsOf = (index: number) => partCount(images, index);

  const move = (step: CursorMove, hint: string) => {
    if (!images.length) {
      return;
    }
    moveTo(stepCursor(place, step, images.length, partsOf));
    announceKey(hint);
  };

  // Touch: a swipe across a screenshot's parts moves through them (from the
  // screenshot swiped on); up and down is the page's own scrolling.
  useSwipeNavigation(
    galleryRef,
    (direction, target) => {
      if (direction !== 'left' && direction !== 'right') {
        return;
      }
      const file = target?.closest<HTMLElement>('[data-testid="screen-card"]')
        ?.dataset.testKey;
      const index = images.findIndex((image) => image.file === file);
      if (index < 0) {
        return;
      }
      const from = { index, part: index === place.index ? place.part : 0 };
      moveTo(
        stepCursor(
          from,
          direction === 'right' ? 'nextPart' : 'previousPart',
          images.length,
          partsOf,
        ),
      );
    },
    swipeActive,
  );
  return move;
};

/**
 * The cursor over the filtered `images`: a screenshot (by file - it stays
 * across filter changes) and one of its parts; the opened screenshot is the
 * cursor's too. `swipeActive`: touch swipes across the gallery move it.
 */
export const useGalleryCursor = (images: ScreenImage[], swipeActive: boolean) => {
  // `index`: where it stood - a screenshot that left the list (filtered,
  // hidden as reviewed) hands the cursor to the one now there.
  const [cursor, setCursor] = useState<Cursor>({
    file: null,
    part: 0,
    index: 0,
  });
  const galleryRef = useRef<HTMLDivElement | null>(null);
  const place = placeOfCursor(images, cursor);
  const { index: cursorIndex, part: cursorPart } = place;
  const currentImage = images[cursorIndex] ?? null;
  const scrollToCursorRef = useScrollToCursor(
    galleryRef,
    currentImage,
    cursorPart,
  );
  const opened = useOpenedScreenshot(images, cursor, setCursor, scrollToCursorRef);

  const moveTo = (next: CursorPlace) => {
    scrollToCursorRef.current = true;
    setCursor({
      file: images[next.index].file,
      part: next.part,
      index: next.index,
    });
  };

  const move = useCursorMoves(
    galleryRef,
    images,
    place,
    moveTo,
    swipeActive && opened.openFile === null,
  );

  /** Hidden once reviewed: the cursor goes on to the next screenshot. */
  const leaveCurrent = () => {
    const neighbour =
      images[cursorIndex + 1] ?? images[cursorIndex - 1] ?? null;
    setCursor({ file: neighbour?.file ?? null, part: 0, index: cursorIndex });
  };

  const selectPart = (index: number, part: number) =>
    setCursor({ file: images[index].file, part, index });

  return {
    galleryRef,
    cursorIndex,
    cursorPart,
    currentImage,
    move,
    leaveCurrent,
    selectPart,
    ...opened,
  };
};
