import { useEffect, useMemo, useState } from 'react';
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

/** The runs, the chosen one and its screenshots, notes and reviewed marks. */
export const useScreenRuns = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [runs, setRuns] = useState<ScreenRun[] | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [exporting, setExporting] = useState(false);

  const loadRuns = () => {
    void axiosConfig.perform_get(
      auth,
      SCREEN_REVIEW_URL,
      (response) => {
        const loaded = (response?.data?.runs ?? []) as ScreenRun[];
        setRuns(loaded);
        setRunId((current) =>
          current && loaded.some((run) => run.run === current)
            ? current
            : (loaded[0]?.run ?? null),
        );
      },
      (error) => {
        setRuns([]);
        showRequestError(enqueueSnackbar, t('screens_load_failed'), error);
      },
    );
  };
  useEffect(() => {
    loadRuns();
    // Once - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const shownDetail = detail?.run === runId ? detail : null;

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
        setDetail((current) =>
          current
            ? {
                ...current,
                reviewed: [
                  ...(current.reviewed ?? []).filter(
                    (entry) => entry.image !== file,
                  ),
                  ...(mark ? [mark] : []),
                ],
              }
            : current,
        );
      },
      (error) =>
        showRequestError(enqueueSnackbar, t('screens_reviewed_failed'), error),
    );
  };

  const updateNotes =
    (file: string) => (update: (notes: ScreenNote[]) => ScreenNote[]) =>
      setDetail((current) => {
        if (!current) {
          return current;
        }
        const others = current.notes.filter((note) => note.image !== file);
        return {
          ...current,
          notes: [
            ...others,
            ...update(current.notes.filter((note) => note.image === file)),
          ],
        };
      });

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
