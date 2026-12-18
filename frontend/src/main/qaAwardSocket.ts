import type { TFunction } from 'i18next';
import type { useSnackbar } from 'notistack';
import axiosConfig from '../axiosConfig';
import type { useAuth } from '../../hooks/CoreAuthProvider';
import { connectLiveSocket } from './liveSocket';
import {
  QA_SOCKET_PATH,
  awardToastText,
  parseQaUpdate,
  type QaNotification,
  type QaUpdate,
} from './qaScoreboardData';

type ToastContext = {
  auth: ReturnType<typeof useAuth>;
  t: TFunction;
  enqueueSnackbar: ReturnType<typeof useSnackbar>['enqueueSnackbar'];
};

/**
 * The toast of points just earned (POST /v1/qa/notifications/ - each once):
 * the returned poll() asks for them, at most one request at a time and not
 * while the tab is hidden. `latest` gives the current auth / t / snackbar.
 */
export const createAwardPoller = (latest: { current: ToastContext }) => {
  let busy = false;
  return () => {
    if (busy || document.visibilityState === 'hidden') {
      return;
    }
    busy = true;
    const current = latest.current;
    void axiosConfig
      .perform_post(
        current.auth,
        '/v1/qa/notifications/',
        {},
        (response) => {
          const awards = (response?.data?.awards ?? []) as QaNotification[];
          if (awards.length) {
            current.enqueueSnackbar(awardToastText(current.t, awards), {
              variant: 'success',
            });
          }
        },
        // Quiet: the next poll tries again.
        () => undefined,
      )
      .finally(() => {
        busy = false;
      });
  };
};

/**
 * The live socket /ws/qa/ (backend QaScoreboardConsumer): every update is
 * passed to onUpdate; reconnects with backoff and closes a silent connection
 * (connectLiveSocket). onOpen runs on every (re)connect.
 */
export const connectQaSocket = ({
  onOpen,
  onUpdate,
}: {
  onOpen: () => void;
  onUpdate: (update: QaUpdate) => void;
}) =>
  connectLiveSocket({
    path: QA_SOCKET_PATH,
    onOpen,
    onMessage: (data) => {
      const update = parseQaUpdate(data);
      if (update) {
        onUpdate(update);
      }
    },
  });
