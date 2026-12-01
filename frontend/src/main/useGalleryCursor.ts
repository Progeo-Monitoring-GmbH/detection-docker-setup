import { useEffect, useRef, useState } from 'react';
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
  const [openFile, setOpenFile] = useState<string | null>(null);
  const galleryRef = useRef<HTMLDivElement | null>(null);
  // Scrolled to after a move (keys, swipes) - not when the page just shows it.
  const scrollToCursor = useRef(false);

  // The cursor's screenshot in the filtered list - gone from it: the one
  // now at its place, from its first part.
  const foundIndex = images.findIndex((image) => image.file === cursor.file);
  const cursorIndex =
    foundIndex >= 0
      ? foundIndex
      : Math.max(Math.min(cursor.index, images.length - 1), 0);
  const partsOf = (index: number) => {
    const image = images[index];
    return image ? slicesOf(image.height, sliceHeightOf(image)).length : 0;
  };
  const cursorPart =
    foundIndex >= 0
      ? Math.min(cursor.part, Math.max(partsOf(cursorIndex) - 1, 0))
      : 0;
  const currentImage = images[cursorIndex] ?? null;

  const moveTo = (next: { index: number; part: number }) => {
    scrollToCursor.current = true;
    setCursor({
      file: images[next.index].file,
      part: next.part,
      index: next.index,
    });
  };

  const move = (step: CursorMove, hint: string) => {
    if (!images.length) {
      return;
    }
    moveTo(
      stepCursor(
        { index: cursorIndex, part: cursorPart },
        step,
        images.length,
        partsOf,
      ),
    );
    announceKey(hint);
  };

  useEffect(() => {
    if (!scrollToCursor.current || !currentImage) {
      return;
    }
    scrollToCursor.current = false;
    const selector = `[data-testid="screen-card"][data-test-key="${CSS.escape(currentImage.file)}"] [data-part-index="${cursorPart}"]`;
    galleryRef.current?.querySelector(selector)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
  });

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
      const from = { index, part: index === cursorIndex ? cursorPart : 0 };
      moveTo(
        stepCursor(
          from,
          direction === 'right' ? 'nextPart' : 'previousPart',
          images.length,
          partsOf,
        ),
      );
    },
    swipeActive && openFile === null,
  );

  /** Hidden once reviewed: the cursor goes on to the next screenshot. */
  const leaveCurrent = () => {
    const neighbour =
      images[cursorIndex + 1] ?? images[cursorIndex - 1] ?? null;
    setCursor({ file: neighbour?.file ?? null, part: 0, index: cursorIndex });
  };

  const selectPart = (index: number, part: number) =>
    setCursor({ file: images[index].file, part, index });

  // The opened screenshot is the cursor's too - paging in it moves the
  // cursor, the gallery stands there once it is closed.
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
    scrollToCursor.current = true;
    openAt(stepTarget(step));
  };
  const canStep = (step: -1 | 1) => images[stepTarget(step)] != null;

  return {
    galleryRef,
    cursorIndex,
    cursorPart,
    currentImage,
    move,
    leaveCurrent,
    selectPart,
    openFile,
    closeOpen: () => setOpenFile(null),
    openAt,
    openIndex,
    stepOpen,
    canStep,
  };
};
