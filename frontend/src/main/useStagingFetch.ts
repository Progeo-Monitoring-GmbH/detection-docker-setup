import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showErrorBar,
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { SCREEN_REVIEW_URL } from './screenReview';
import { useLatestRef } from '../components/ui/useLatestRef';

/** GET/POST /v1/screen-review/fetch/ (backend helper/screen_review_fetch.py). */
type FetchState = {
  status: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  runs?: string[];
  files?: number;
  skipped?: number;
  error?: string;
  at?: string;
};

const POLL_MS = 3000;
const URL = `${SCREEN_REVIEW_URL}fetch/`;

const isFetching = (state: FetchState | null) =>
  state?.status === 'queued' || state?.status === 'running';

/** The end of a watched fetch: a message, and after success `onFetched`. */
const useEndReport = (onFetched: () => void) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const onFetchedRef = useLatestRef(onFetched);
  return (next: FetchState | null) => {
    if (next?.status === 'failed') {
      showErrorBar(
        enqueueSnackbar,
        t('screens_fetch_failed', { error: next.error ?? '' }),
      );
    } else {
      showSuccessBar(
        enqueueSnackbar,
        t('screens_fetch_done', { count: next?.runs?.length ?? 0 }),
      );
      onFetchedRef.current();
    }
  };
};

// While it runs: ask again, and report the end once.
const usePollWhileFetching = (
  state: FetchState | null,
  settle: (next: FetchState | null) => void,
) => {
  const auth = useAuth();
  const settleRef = useLatestRef(settle);
  const fetching = isFetching(state);
  useEffect(() => {
    if (!fetching) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void axiosConfig.perform_get(auth, URL, (response) =>
        settleRef.current((response?.data?.state ?? null) as FetchState | null),
      );
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [auth, fetching, state, settleRef]);
};

/**
 * The staging fetch of the screen review: whether it is offered (`enabled`),
 * its state, and `start`. The backend works in the background; this asks
 * every few seconds until it is done.
 */
export const useStagingFetch = (onFetched: () => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<FetchState | null>(null);
  // Only a fetch started (or seen running) here reports its end.
  const watching = useRef(false);
  const report = useEndReport(onFetched);

  // A new state - the end of a watched fetch is reported once.
  const settle = (next: FetchState | null) => {
    setState(next);
    if (!watching.current || isFetching(next)) {
      return;
    }
    watching.current = false;
    report(next);
  };

  useEffect(() => {
    void axiosConfig.perform_get(auth, URL, (response) => {
      setEnabled(Boolean(response?.data?.enabled));
      const current = (response?.data?.state ?? null) as FetchState | null;
      setState(current);
      watching.current = isFetching(current);
    });
    // Once - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  usePollWhileFetching(state, settle);

  const start = () => {
    watching.current = true;
    setState({ status: 'queued' });
    void axiosConfig.perform_post(
      auth,
      URL,
      {},
      // Without a task queue (local development) it is already done here.
      (response) =>
        settle((response?.data?.state ?? { status: 'queued' }) as FetchState),
      (error) => {
        watching.current = false;
        setState({ status: 'idle' });
        showRequestError(
          enqueueSnackbar,
          t('screens_fetch_failed', { error: '' }),
          error,
        );
      },
    );
  };

  return { enabled, state, fetching: isFetching(state), start };
};
