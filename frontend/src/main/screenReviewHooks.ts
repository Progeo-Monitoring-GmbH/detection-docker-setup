import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import {
  SCREEN_REVIEW_URL,
  type NoteScope,
  type ScreenDevice,
  type ScreenNote,
} from './screenReview';

/* Hooks of the screenshot review (ScreenReviewView.tsx): screenshots, note requests, scope labels. */

/**
 * The screenshot as an object URL (it needs the login's header) - fetched
 * once per run and file while `enabled`, kept in `cache` for the page's life.
 * `failed`: the request went wrong (tried again when the card comes back).
 */
export const useScreenshotSrc = (
  cache: Map<string, string>,
  run: string,
  file: string,
  enabled: boolean,
) => {
  const auth = useAuth();
  const key = `${run}/${file}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    src: string | null;
  } | null>(null);
  const cached = cache.get(key) ?? null;
  useEffect(() => {
    if (!enabled || cached) {
      return undefined;
    }
    let alive = true;
    void axiosConfig.perform_get(
      auth,
      `${SCREEN_REVIEW_URL}${run}/image/${file}/`,
      (response) => {
        const src = URL.createObjectURL(response.data as Blob);
        cache.set(key, src);
        if (alive) {
          setLoaded({ key, src });
        }
      },
      () => {
        if (alive) {
          setLoaded({ key, src: null });
        }
      },
      { responseType: 'blob' },
    );
    return () => {
      alive = false;
    };
    // Once per image - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, cached]);
  const settled = loaded?.key === key ? loaded : null;
  return {
    src: cached ?? settled?.src ?? null,
    failed: !cached && settled !== null && settled.src === null,
  };
};

/**
 * Whether the element has come near the window (a screen above or below) -
 * once true it stays (its screenshot is loaded then). Without an
 * IntersectionObserver (jsdom): at once.
 */
export const useNearViewport = (ref: RefObject<HTMLElement | null>) => {
  const [near, setNear] = useState(
    () => typeof IntersectionObserver === 'undefined',
  );
  useEffect(() => {
    const element = ref.current;
    if (near || !element) {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
        }
      },
      { rootMargin: '100% 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, ref]);
  return near;
};

export type NotesUpdate =(update: (notes: ScreenNote[]) => ScreenNote[]) => void;
type NotePayload = Partial<
  Pick<ScreenNote, 'image' | 'kind' | 'action' | 'comment' | 'geometry' | 'scope' | 'done'>
>;

/**
 * The requests on the notes of `run` - each result handed to `onNotes`
 * (a saved note replaces its old self or is added, a deleted one leaves).
 */
export const useNoteRequests = (run: string, onNotes: NotesUpdate) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const url = (id?: number) =>
    `${SCREEN_REVIEW_URL}${run}/notes/${id != null ? `${id}/` : ''}`;
  const saved =
    (then?: () => void) => (response: { data: { note: ScreenNote } }) => {
      const note = response.data.note;
      onNotes((current) =>
        current.some((entry) => entry.id === note.id)
          ? current.map((entry) => (entry.id === note.id ? note : entry))
          : [...current, note],
      );
      then?.();
    };
  const failed = (then?: () => void) => (error: unknown) => {
    then?.();
    showRequestError(enqueueSnackbar, t('screens_note_failed'), error);
  };
  return {
    create: (payload: NotePayload, done?: () => void, error?: () => void) =>
      void axiosConfig.perform_post(
        auth,
        url(),
        payload,
        saved(done),
        failed(error),
      ),
    patch: (
      id: number,
      payload: NotePayload,
      done?: () => void,
      error?: () => void,
    ) =>
      void axiosConfig.perform_patch(
        auth,
        url(id),
        payload,
        saved(done),
        failed(error),
      ),
    remove: (id: number, done?: () => void) => {
      axiosConfig.updateToken();
      void axiosConfig.holder
        .delete(url(id))
        .then(() => {
          onNotes((current) => current.filter((note) => note.id !== id));
          done?.();
        })
        .catch(failed());
    },
  };
};

/** "Only this screen" / "All phone screens" / "Everywhere" - the device of the screenshot. */
export const useScopeLabel = () => {
  const { t } = useTranslation();
  return (scope: NoteScope, device: ScreenDevice) =>
    scope === 'device'
      ? t(`screens_scope_device_${device}`)
      : t(`screens_scope_${scope}`);
};
