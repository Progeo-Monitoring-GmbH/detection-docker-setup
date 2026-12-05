import { useEffect, useState, type ReactNode } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import { announceKey } from '../components/ui/KeyHints';
import useIsMobile from '../components/ui/useIsMobile';
import { useKeyNavigation } from '../components/ui/useDirectionalNavigation';
import { staffFlags } from './access';
import { ScreenFailures } from './ScreenLocation';
import ScreenCard from './ScreenCard';
import ScreenEditor from './ScreenEditor';
import GeneralNotes, { type GeneralDraft } from './ScreenGeneralNotes';
import {
  GalleryHints,
  ScreenReviewFilters,
  ScreenReviewToolbar,
} from './ScreenReviewFilters';
import type { NotesUpdate } from './screenReviewHooks';
import { useGalleryCursor } from './useGalleryCursor';
import { useRunImages, useScreenRuns, type RunDetail } from './useScreenRuns';
import {
  ALL_SCREENS,
  type ReviewedMark,
  type ScreenFilter,
  type ScreenImage,
  type ScreenNote,
  type ScreenRun,
} from './screenReview';
import './ScreenReviewView.css';

/** The runs' select and filters - a spinner until the runs are there. */
const RunsArea = ({
  runs,
  children,
}: {
  runs: ScreenRun[] | null;
  children: (runs: ScreenRun[]) => ReactNode;
}) => {
  const { t } = useTranslation();
  if (runs === null) {
    return <Spinner animation="border" size="sm" />;
  }
  if (runs.length === 0) {
    return (
      <div className="text-muted" data-testid="screens-no-runs">
        {t('screens_no_runs')}
      </div>
    );
  }
  return children(runs);
};

type GalleryCursor = ReturnType<typeof useGalleryCursor>;

/** "Reviewed" on a screenshot: marks it, a second click takes the mark back. */
const reviewedToggle =
  (
    runId: string | null,
    reviewedMarks: Map<string, ReviewedMark>,
    hideReviewed: boolean,
    cursor: GalleryCursor,
    save: (file: string, marking: boolean) => void,
  ) =>
  (file: string) => {
    if (!runId) {
      return;
    }
    const marking = !reviewedMarks.has(file);
    // Hidden once reviewed: the cursor goes on to the next screenshot.
    if (marking && hideReviewed && cursor.currentImage?.file === file) {
      cursor.leaveCurrent();
    }
    save(file, marking);
  };

/** Keys on the page: parts and screenshots, "r" reviewed, Enter comments. */
const useGalleryKeys = (
  cursor: GalleryCursor,
  onToggleReviewed: (file: string) => void,
  active: boolean,
) => {
  const { currentImage } = cursor;
  useKeyNavigation(
    {
      left: () => cursor.move('previousPart', 'screens-part'),
      right: () => cursor.move('nextPart', 'screens-part'),
      up: () => cursor.move('previousScreen', 'screens-screen'),
      down: () => cursor.move('nextScreen', 'screens-screen'),
      keys: {
        r: () => {
          if (currentImage) {
            announceKey('screens-reviewed');
            onToggleReviewed(currentImage.file);
          }
        },
        enter: () => currentImage && cursor.openAt(cursor.cursorIndex),
      },
    },
    active,
  );
};

/**
 * The filtered screenshots as cards - or that the filter leaves none - and
 * the opened one in the editor (any of the run's screenshots). A spinner
 * while the chosen run loads.
 */
const Gallery = ({
  detail,
  images,
  notes,
  cache,
  reviewedMarks,
  cursor,
  onToggleReviewed,
  onNotes,
}: {
  detail: RunDetail | null;
  images: ScreenImage[];
  notes: Map<string, ScreenNote[]>;
  cache: Map<string, string>;
  reviewedMarks: Map<string, ReviewedMark>;
  cursor: GalleryCursor;
  onToggleReviewed: (file: string) => void;
  onNotes: (file: string) => NotesUpdate;
}) => {
  const { t } = useTranslation();
  if (!detail) {
    return (
      <div className="text-center py-4">
        <Spinner animation="border" size="sm" />
      </div>
    );
  }
  const { run } = detail;
  const openImage =
    detail.images.find((image) => image.file === cursor.openFile) ?? null;
  return (
    <>
      {images.length === 0 && (
        <div className="text-muted text-center py-4">
          {t('screens_empty_filter')}
        </div>
      )}
      <div
        ref={cursor.galleryRef}
        className="screen-gallery"
        data-testid="screens-gallery"
      >
        {images.map((image, index) => (
          <ScreenCard
            key={image.file}
            run={run}
            image={image}
            notes={notes.get(image.file) ?? []}
            cache={cache}
            activePart={index === cursor.cursorIndex ? cursor.cursorPart : null}
            // The cursor's screenshot and its neighbours - the opened one is
            // the cursor's, so the editor's next one is loaded already too.
            preload={Math.abs(index - cursor.cursorIndex) <= 1}
            reviewed={reviewedMarks.get(image.file) ?? null}
            onOpen={() => cursor.openAt(index)}
            onSelectPart={(part) => cursor.selectPart(index, part)}
            onToggleReviewed={() => onToggleReviewed(image.file)}
          />
        ))}
      </div>

      {openImage && (
        <ScreenEditor
          run={run}
          image={openImage}
          notes={notes.get(openImage.file) ?? []}
          cache={cache}
          position={{ index: cursor.openIndex, total: images.length }}
          canStep={cursor.canStep}
          onStep={cursor.stepOpen}
          onClose={cursor.closeOpen}
          onNotes={onNotes(openImage.file)}
        />
      )}
    </>
  );
};

/** Below the filters, once the run is loaded: the key hints, its general notes and failed captures. */
const RunExtras = ({
  detail,
  hasImages,
  runNotes,
  onNotes,
  draft,
  onDraft,
}: {
  detail: RunDetail | null;
  hasImages: boolean;
  runNotes: ScreenNote[];
  onNotes: NotesUpdate;
  draft: GeneralDraft | null;
  onDraft: (draft: GeneralDraft | null) => void;
}) => {
  const touch = useIsMobile('(pointer: coarse)');
  if (!detail) {
    return null;
  }
  return (
    <>
      {hasImages && <GalleryHints touch={touch} />}
      <GeneralNotes
        run={detail.run}
        notes={runNotes}
        onNotes={onNotes}
        draft={draft}
        onDraft={onDraft}
      />
      <ScreenFailures failures={detail.failures ?? []} />
    </>
  );
};

/** ?run=…&image=… (the top bar's "Report a bug"): the screenshot to open - the address is cleaned once it is. */
const useReviewLink = () => {
  const [params, setParams] = useSearchParams();
  return {
    run: params.get('run'),
    image: params.get('image'),
    clear: () => setParams({}, { replace: true }),
  };
};

/**
 * Opens the linked screenshot once its run is shown - with every
 * screenshot shown (a filter could hide it). A screenshot the run lacks:
 * the link is dropped.
 */
const useOpenLinked = (
  link: ReturnType<typeof useReviewLink>,
  shownDetail: RunDetail | null,
  images: ScreenImage[],
  cursor: GalleryCursor,
  resetFilter: () => void,
) => {
  useEffect(() => {
    if (link.image) {
      resetFilter();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.image]);
  useEffect(() => {
    if (!link.image || !shownDetail || shownDetail.run !== link.run) {
      return;
    }
    const index = images.findIndex((image) => image.file === link.image);
    if (index >= 0) {
      cursor.openAt(index);
      link.clear();
    } else if (!shownDetail.images.some((image) => image.file === link.image)) {
      link.clear();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.image, link.run, shownDetail, images]);
};

/**
 * /review/screens/ (staff): the screenshots of a build - every route, pc and
 * mobile, as a user and as staff (python manage.py e2e_screenshots) - cut
 * into numbered parts side by side. A screenshot opens for comments: an
 * arrow (move it there), an area or the whole screen, each with what to do.
 * "Export" gives a ZIP with the commented screenshots and a PROMPT.md.
 */
const ScreenReviewView = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const isSuperuser = staffFlags(auth?.user).isSuperuser;
  const link = useReviewLink();
  const screenRuns = useScreenRuns(link.run);
  const { runs, runId, shownDetail } = screenRuns;
  const [filter, setFilter] = useState<ScreenFilter>(ALL_SCREENS);
  const setFilterPart = (part: Partial<ScreenFilter>) =>
    setFilter((current) => ({ ...current, ...part }));
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The general note being written / changed (its dialog open).
  const [generalDraft, setGeneralDraft] = useState<GeneralDraft | null>(null);
  // The object URLs of the loaded screenshots - freed when the page is left.
  const [cache] = useState(() => new Map<string, string>());
  useEffect(
    () => () => cache.forEach((src) => URL.revokeObjectURL(src)),
    [cache],
  );

  const { notes, runNotes, reviewedMarks, images, reviewedCount } =
    useRunImages(shownDetail, filter);
  const cursor = useGalleryCursor(images, Boolean(shownDetail));
  useOpenLinked(link, shownDetail, images, cursor, () =>
    setFilter(ALL_SCREENS),
  );

  const toggleReviewed = reviewedToggle(
    runId,
    reviewedMarks,
    filter.hideReviewed,
    cursor,
    screenRuns.saveReviewed,
  );

  useGalleryKeys(
    cursor,
    toggleReviewed,
    Boolean(shownDetail) &&
      cursor.openFile === null &&
      generalDraft === null &&
      images.length > 0,
  );

  return (
    <div className="screen-review" data-testid="page-screen-review">
      <PanelCard
        title={t('screens_title')}
        actions={
          <ScreenReviewToolbar
            detail={shownDetail}
            runId={runId}
            isSuperuser={isSuperuser}
            exporting={screenRuns.exporting}
            onFetched={screenRuns.loadRuns}
            onGeneralNote={() => setGeneralDraft({ id: null, comment: '' })}
            onExport={screenRuns.exportZip}
            onDeleteRun={() => setConfirmDelete(true)}
          />
        }
        testId="screens-panel"
      >
        <div className="small text-muted mb-3">{t('screens_intro')}</div>
        <RunsArea runs={runs}>
          {(loaded) => (
            <ScreenReviewFilters
              runs={loaded}
              runId={runId}
              onRun={screenRuns.setRunId}
              filter={filter}
              onFilter={setFilterPart}
              shownCount={images.length}
              reviewedCount={reviewedCount}
              total={shownDetail?.images.length ?? 0}
            />
          )}
        </RunsArea>
        <RunExtras
          detail={shownDetail}
          hasImages={images.length > 0}
          runNotes={runNotes}
          onNotes={screenRuns.updateNotes('')}
          draft={generalDraft}
          onDraft={setGeneralDraft}
        />
      </PanelCard>

      {runId && (
        <Gallery
          detail={shownDetail}
          images={images}
          notes={notes}
          cache={cache}
          reviewedMarks={reviewedMarks}
          cursor={cursor}
          onToggleReviewed={toggleReviewed}
          onNotes={screenRuns.updateNotes}
        />
      )}

      <ConfirmDialog
        show={confirmDelete}
        title={t('screens_delete_run')}
        message={t('screens_delete_confirm', { run: runId ?? '' })}
        confirmLabel={t('screens_delete_run')}
        cancelLabel={t('screens_cancel')}
        onConfirm={() => screenRuns.deleteRun(() => setConfirmDelete(false))}
        onCancel={() => setConfirmDelete(false)}
        testId="screens-delete-confirm"
      />
    </div>
  );
};

export default ScreenReviewView;
