import type { TFunction } from 'i18next';
import type { useSnackbar } from 'notistack';
import axiosConfig from '../axiosConfig';
import { getWsBaseUrl } from '../backendUrl';
import type { useAuth } from '../../hooks/CoreAuthProvider';
import {
  QA_SOCKET_PATH,
  awardToastText,
  parseQaUpdate,
  type QaNotification,
  type QaUpdate,
} from './qaScoreboardData';

/** The socket's heartbeat comes every 20 s (backend) - silence this long: reconnect. */
const SOCKET_WATCHDOG_MS = 60_000;
const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 120_000;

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
 * (SOCKET_WATCHDOG_MS). onOpen runs on every (re)connect.
 */
export const connectQaSocket = ({
  onOpen,
  onUpdate,
}: {
  onOpen: () => void;
  onUpdate: (update: QaUpdate) => void;
}) => {
  let disposed = false;
  let socket: WebSocket | null = null;
  let socketOpen = false;
  let watchdog: number | undefined;
  let reconnectTimer: number | undefined;
  let reconnectDelay = RECONNECT_MIN_MS;
  const armWatchdog = () => {
    window.clearTimeout(watchdog);
    watchdog = window.setTimeout(() => socket?.close(), SOCKET_WATCHDOG_MS);
  };
  const connect = () => {
    if (disposed || typeof WebSocket === 'undefined') {
      return;
    }
    const ws = new WebSocket(`${getWsBaseUrl()}${QA_SOCKET_PATH}`);
    socket = ws;
    ws.onopen = () => {
      socketOpen = true;
      reconnectDelay = RECONNECT_MIN_MS;
      armWatchdog();
      onOpen();
    };
    ws.onmessage = (event) => {
      armWatchdog();
      const update = parseQaUpdate(event.data);
      if (update) {
        onUpdate(update);
      }
    };
    ws.onclose = () => {
      socketOpen = false;
      window.clearTimeout(watchdog);
      if (!disposed) {
        reconnectTimer = window.setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
      }
    };
  };
  connect();

  return {
    isOpen: () => socketOpen,
    close: () => {
      disposed = true;
      window.clearTimeout(watchdog);
      window.clearTimeout(reconnectTimer);
      socket?.close();
    },
  };
};
