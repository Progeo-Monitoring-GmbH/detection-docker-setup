import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import {
  SCREEN_REVIEW_URL,
  commentedImages,
  filterImages,
  generalNotes,
  notesByImage,
  type ReviewedMark,
  type ScreenFailure,
  type ScreenFilter,
  type ScreenImage,
  type ScreenNote,
  type ScreenRun,
} from './screenReview';

/* The runs of the screenshot review (ScreenReviewView.tsx): loading, notes, reviewed marks, export, deletion. */

export type RunDetail = {
  run: string;
  images: ScreenImage[];
  notes: ScreenNote[];
  reviewed?: ReviewedMark[];
  /** The dialogs (and pages) the capture could not take - runs before: missing. */
  failures?: ScreenFailure[];
};

/** The detail with the screenshot's reviewed mark replaced by `mark` (none: removed). */
const withReviewedMark = (
  detail: RunDetail | null,
  file: string,
  mark: ReviewedMark | null,
) =>
  detail
    ? {
        ...detail,
        reviewed: [
          ...(detail.reviewed ?? []).filter((entry) => entry.image !== file),
          ...(mark ? [mark] : []),
        ],
      }
    : detail;

/** The detail with the screenshot's notes passed through `update`. */
const withImageNotes = (
  detail: RunDetail | null,
  file: string,
  update: (notes: ScreenNote[]) => ScreenNote[],
) => {
  if (!detail) {
    return detail;
  }
  const others = detail.notes.filter((note) => note.image !== file);
  return {
    ...detail,
    notes: [
      ...others,
      ...update(detail.notes.filter((note) => note.image === file)),
    ],
  };
};

/** The run to show after loading: `preferred` if it is there, else the shown one while it exists, else the first. */
export const chooseRun = (
  loaded: ScreenRun[],
  current: string | null,
  preferred: string | null = null,
) => {
  const exists = (id: string | null) =>
    id !== null && loaded.some((run) => run.run === id);
  if (exists(preferred)) {
    return preferred;
  }
  return exists(current) ? current : (loaded[0]?.run ?? null);
};

/**
 * The runs and the chosen one. `preferredRun` (a link's ?run=, the top
 * bar's "Report a bug"): loaded again and chosen - its run may be new.
 */
const useRunList = (preferredRun: string | null) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [runs, setRuns] = useState<ScreenRun[] | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const loadedOnce = useRef(false);

  const loadRuns = (preferred: string | null = null) => {
    void axiosConfig.perform_get(
      auth,
      SCREEN_REVIEW_URL,
      (response) => {
        const loaded = (response?.data?.runs ?? []) as ScreenRun[];
        setRuns(loaded);
        setRunId((current) => chooseRun(loaded, current, preferred));
      },
      (error) => {
        setRuns([]);
        showRequestError(enqueueSnackbar, t('screens_load_failed'), error);
      },
    );
  };
  useEffect(() => {
    // On opening, then again for each run a link asks for (not when the
    // link is cleared) - `auth` changes with the path.
    if (preferredRun === null && loadedOnce.current) {
      return;
    }
    loadedOnce.current = true;
    loadRuns(preferredRun);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferredRun]);

  return { runs, runId, setRunId, loadRuns };
};

/** The chosen run's screenshots, notes and reviewed marks, and changing them. */
const useRunDetail = (runId: string | null) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [detail, setDetail] = useState<RunDetail | null>(null);

  useEffect(() => {
    if (!runId) {
      return undefined;
    }
    let alive = true;
    void axiosConfig.perform_get(
      auth,
      `${SCREEN_REVIEW_URL}${runId}/`,
      (response) => alive && setDetail(response?.data as RunDetail),
      (error) =>
        alive &&
        showRequestError(enqueueSnackbar, t('screens_load_failed'), error),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  /** Marks a screenshot as reviewed (or not) - the answer replaces its mark. */
  const saveReviewed = (file: string, marking: boolean) => {
    if (!runId) {
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `${SCREEN_REVIEW_URL}${runId}/reviewed/`,
      { image: file, reviewed: marking },
      (response) => {
        const mark = (response?.data?.reviewed ?? null) as ReviewedMark | null;
        setDetail((current) => withReviewedMark(current, file, mark));
      },
      (error) =>
        showRequestError(enqueueSnackbar, t('screens_reviewed_failed'), error),
    );
  };

  const updateNotes =
    (file: string) => (update: (notes: ScreenNote[]) => ScreenNote[]) =>
      setDetail((current) => withImageNotes(current, file, update));

  return { detail, setDetail, saveReviewed, updateNotes };
};

/** The run's screenshots and notes as a ZIP download. */
const useRunExport = (runId: string | null) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [exporting, setExporting] = useState(false);

  const exportZip = () => {
    if (!runId) {
      return;
    }
    setExporting(true);
    void axiosConfig.perform_get(
      auth,
      `${SCREEN_REVIEW_URL}${runId}/export/`,
      (response) => {
        const url = URL.createObjectURL(response.data as Blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `screen-review-${runId}.zip`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setExporting(false);
      },
      (error) => {
        setExporting(false);
        showRequestError(enqueueSnackbar, t('screens_export_failed'), error);
      },
      { responseType: 'blob' },
    );
  };

  return { exporting, exportZip };
};

/** The runs, the chosen one and its screenshots, notes and reviewed marks. */
export const useScreenRuns = (preferredRun: string | null = null) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const { runs, runId, setRunId, loadRuns } = useRunList(preferredRun);
  const { detail, setDetail, saveReviewed, updateNotes } = useRunDetail(runId);
  const { exporting, exportZip } = useRunExport(runId);

  const shownDetail = detail?.run === runId ? detail : null;

  const deleteRun = (onDeleted: () => void) => {
    if (!runId) {
      return;
    }
    axiosConfig.updateToken();
    void axiosConfig.holder
      .delete(`${SCREEN_REVIEW_URL}${runId}/`)
      .then(() => {
        onDeleted();
        setRunId(null);
        setDetail(null);
        loadRuns();
      })
      .catch((error: unknown) =>
        showRequestError(enqueueSnackbar, t('screens_delete_failed'), error),
      );
  };

  return {
    runs,
    runId,
    setRunId,
    shownDetail,
    loadRuns,
    saveReviewed,
    updateNotes,
    exporting,
    exportZip,
    deleteRun,
  };
};

/** The run's notes per screenshot, its general notes, reviewed marks and the filtered screenshots. */
export const useRunImages = (
  shownDetail: RunDetail | null,
  filter: ScreenFilter,
) => {
  const notes = useMemo(
    () => notesByImage(shownDetail?.notes ?? []),
    [shownDetail],
  );
  const runNotes = useMemo(
    () => generalNotes(shownDetail?.notes ?? []),
    [shownDetail],
  );
  // A screenshot counts as commented while one of its notes is open.
  const commented = useMemo(() => commentedImages(notes), [notes]);
  const reviewedMarks = useMemo(
    () =>
      new Map((shownDetail?.reviewed ?? []).map((mark) => [mark.image, mark])),
    [shownDetail],
  );
  const images = useMemo(
    () =>
      filterImages(
        shownDetail?.images ?? [],
        filter,
        commented,
        new Set(reviewedMarks.keys()),
      ),
    [shownDetail, filter, commented, reviewedMarks],
  );
  const reviewedCount = (shownDetail?.images ?? []).filter((image) =>
    reviewedMarks.has(image.file),
  ).length;
  return { notes, runNotes, reviewedMarks, images, reviewedCount };
};
