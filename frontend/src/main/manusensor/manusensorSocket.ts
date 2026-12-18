/**
 * The live socket of /manusensor/ (backend ManuSensorConsumer): logs in with
 * the page's JWT as its first message, passes every message on, reconnects
 * with a growing delay and closes a silent connection (the backend's
 * heartbeat comes every 20 s). Closed as forbidden (4403 - no manuSensor
 * permission): no reconnect.
 */
import { connectLiveSocket } from '../liveSocket';
import { type LiveMessage, MANUSENSOR_SOCKET_PATH, parseLiveMessage } from './moduleAccess';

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
  const { close } = connectLiveSocket({
    path: MANUSENSOR_SOCKET_PATH,
    onOpen: (ws) => ws.send(JSON.stringify({ type: 'auth', token: authToken() })),
    onMessage: (data) => {
      const message = parseLiveMessage(data);
      if (message) {
        onMessage(message);
      }
    },
    // Dropped, or not logged in yet (4401): again later, with the token then -
    // but never once forbidden.
    stopOn: (code) => code === CLOSE_FORBIDDEN,
  });
  return { close };
};
