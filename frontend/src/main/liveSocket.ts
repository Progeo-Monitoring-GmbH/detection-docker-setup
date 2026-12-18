import { getWsBaseUrl } from '../backendUrl';

/** The backend's heartbeat comes every 20 s - silence this long: reconnect. */
const SOCKET_WATCHDOG_MS = 60_000;
const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 120_000;

/**
 * A live socket at `path`: `onOpen` on every (re)connect, `onMessage` with
 * each message's data; reconnects with a growing delay and closes a silent
 * connection. A close code `stopOn` accepts: no reconnect.
 */
export const connectLiveSocket = ({
  path,
  onOpen,
  onMessage,
  stopOn = () => false,
}: {
  path: string;
  onOpen: (ws: WebSocket) => void;
  onMessage: (data: unknown) => void;
  stopOn?: (code: number) => boolean;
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
    const ws = new WebSocket(`${getWsBaseUrl()}${path}`);
    socket = ws;
    ws.onopen = () => {
      socketOpen = true;
      reconnectDelay = RECONNECT_MIN_MS;
      armWatchdog();
      onOpen(ws);
    };
    ws.onmessage = (event) => {
      armWatchdog();
      onMessage(event.data);
    };
    ws.onclose = (event) => {
      socketOpen = false;
      window.clearTimeout(watchdog);
      if (disposed || stopOn(event.code)) {
        return;
      }
      reconnectTimer = window.setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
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
