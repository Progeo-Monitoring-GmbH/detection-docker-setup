import {
  useId,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import {
  sliceHeightOf,
  slicesOf,
  type DraftShape,
  type ScreenImage,
  type ScreenNote,
  type Slice,
} from './screenReview';
import { StitchedLens, useStitchedLens } from './StitchedLens';
import { PartShapes, shapesOf } from './StitchedShapes';
import { useStitchedDraw } from './useStitchedDraw';
import './StitchedScreenshot.css';

type StitchedScreenshotProps = {
  /** The image (an object URL); null while it loads. */
  src: string | null;
  /** The image could not be loaded - a message instead of the spinner. */
  failed?: boolean;
  image: ScreenImage;
  /** Screen height of a full part (px) - the parts scale to it. */
  partHeight: number;
  notes?: ScreenNote[];
  selectedNoteId?: number | null;
  onSelectNote?: (id: number) => void;
  /** The shape drawn with the pointer; null: no drawing. */
  tool?: 'arrow' | 'area' | null;
  /** The lens' magnification over the parts; null: no lens. */
  lens?: number | null;
  /** The part the gallery's keyboard / swipe cursor is on - framed. */
  activePart?: number | null;
  /** The shape being drawn / not saved yet - shown like a note. */
  draft?: DraftShape | null;
  /** The shape while it is drawn (done: false) and when let go (done: true; null: too short). */
  onDraft?: (shape: DraftShape | null, done: boolean) => void;
  testId?: string;
};

/** One part: a window onto the image with the notes over it, and its number. */
const StitchedPart = ({
  slice,
  src,
  failed,
  image,
  scale,
  active,
  onPointerDown,
  children,
}: {
  slice: Slice;
  src: string | null;
  failed: boolean;
  image: ScreenImage;
  scale: number;
  active: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) => {
  const { t } = useTranslation();
  const partWidth = image.width * scale;
  return (
    <div
      className={`stitched-part${active ? ' stitched-part--active' : ''}`}
      data-part-index={slice.index}
    >
      <div
        className="stitched-slice"
        data-slice-index={slice.index}
        style={{
          width: `${partWidth}px`,
          height: `${slice.height * scale}px`,
          backgroundImage: src ? `url(${src})` : undefined,
          backgroundSize: `${partWidth}px ${image.height * scale}px`,
          backgroundPosition: `0 ${-slice.top * scale}px`,
        }}
        onPointerDown={onPointerDown}
      >
        {!src && (
          <div
            className={`stitched-loading${failed ? ' stitched-loading--failed' : ''}`}
            data-testid={failed ? 'stitched-failed' : 'stitched-loading'}
          >
            {failed ? (
              t('screens_image_failed')
            ) : (
              <Spinner animation="border" size="sm" />
            )}
          </div>
        )}
        <svg
          className="stitched-overlay"
          viewBox={`0 ${slice.top} ${image.width} ${slice.height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {children}
        </svg>
      </div>
      <span
        className="stitched-part-number"
        title={t('screens_part', { number: slice.index + 1 })}
      >
        {slice.index + 1}
      </span>
    </div>
  );
};

/**
 * A long screenshot cut into parts of a window's height, side by side -
 * each framed and numbered, so the page reads left to right without
 * scrolling down. Every part is a window onto the same image; the notes
 * (arrows, areas) are drawn in image pixels over each part, so a note
 * crossing two parts shows on both. With a `tool` the pointer draws a new
 * shape (it may run over several parts).
 */
const StitchedScreenshot = ({
  src,
  failed = false,
  image,
  partHeight,
  notes = [],
  selectedNoteId = null,
  onSelectNote,
  tool = null,
  lens = null,
  draft = null,
  activePart = null,
  onDraft,
  testId = 'stitched-screenshot',
}: StitchedScreenshotProps) => {
  const markerId = useId().replace(/:/g, '');
  const sliceHeight = sliceHeightOf(image);
  const slices = slicesOf(image.height, sliceHeight);
  const scale = partHeight / sliceHeight;
  const { rootRef, startDrag } = useStitchedDraw({
    tool,
    onDraft,
    image,
    slices,
    sliceHeight,
    scale,
  });
  const shapes = shapesOf(notes, draft);
  const lensView = useStitchedLens(lens, slices, scale);
  const lensOn = lens !== null && src !== null;

  return (
    <div
      ref={rootRef}
      className={`stitched${tool ? ' stitched--drawing' : ''}${lensOn ? ' stitched--lens' : ''}`}
      data-testid={testId}
      {...lensView.handlers}
    >
      {slices.map((slice) => (
        <StitchedPart
          key={slice.index}
          slice={slice}
          src={src}
          failed={failed}
          image={image}
          scale={scale}
          active={slice.index === activePart}
          onPointerDown={(event) => startDrag(event, slice)}
        >
          <PartShapes
            shapes={shapes}
            markerId={markerId}
            scale={scale}
            selectedNoteId={selectedNoteId}
            selectOf={({ note, draft: isDraft }) =>
              !isDraft && onSelectNote && !tool
                ? () => onSelectNote(note.id)
                : undefined
            }
          />
        </StitchedPart>
      ))}
      <StitchedLens
        point={lensView.point}
        src={src}
        image={image}
        scale={scale}
        zoom={lens}
      >
        {(lensScale) => (
          <PartShapes
            shapes={shapes}
            // Its own arrow heads: sized for the lens' scale.
            markerId={`${markerId}lens`}
            scale={lensScale}
            selectedNoteId={selectedNoteId}
            selectOf={() => undefined}
          />
        )}
      </StitchedLens>
    </div>
  );
};

export default StitchedScreenshot;
