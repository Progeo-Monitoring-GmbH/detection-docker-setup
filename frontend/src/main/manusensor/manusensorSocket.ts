/**
 * The live socket of /manusensor/ (backend ManuSensorConsumer): logs in with
 * the page's JWT as its first message, passes every message on, reconnects
 * with a growing delay and closes a silent connection (the backend's
 * heartbeat comes every 20 s). Closed as forbidden (4403 - no manuSensor
 * permission): no reconnect.
 */
import { getWsBaseUrl } from '../../backendUrl';
import { type LiveMessage, MANUSENSOR_SOCKET_PATH, parseLiveMessage } from './moduleAccess';

const SOCKET_WATCHDOG_MS = 60_000;
const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 120_000;
const CLOSE_FORBIDDEN = 4403;

/** The SPA's login (a JWT) - a browser can't send headers with a websocket. */
const authToken = () => {
  try {
    return localStorage.getItem('authToken');
  } catch {
    return null;
  }
};

export const connectManuSensorSocket = (onMessage: (message: LiveMessage) => void) => {
  let disposed = false;
  let socket: WebSocket | null = null;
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
    const ws = new WebSocket(`${getWsBaseUrl()}${MANUSENSOR_SOCKET_PATH}`);
    socket = ws;
    ws.onopen = () => {
      reconnectDelay = RECONNECT_MIN_MS;
      armWatchdog();
      ws.send(JSON.stringify({ type: 'auth', token: authToken() }));
    };
    ws.onmessage = (event) => {
      armWatchdog();
      const message = parseLiveMessage(event.data);
      if (message) {
        onMessage(message);
      }
    };
    ws.onclose = (event) => {
      window.clearTimeout(watchdog);
      if (disposed || event.code === CLOSE_FORBIDDEN) {
        return;
      }
      // Dropped, or not logged in yet (4401): again later, with the token then.
      reconnectTimer = window.setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
    };
  };
  connect();

  return {
    close: () => {
      disposed = true;
      window.clearTimeout(watchdog);
      window.clearTimeout(reconnectTimer);
      socket?.close();
    },
  };
};
