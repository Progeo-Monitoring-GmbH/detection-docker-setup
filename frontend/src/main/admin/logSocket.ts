import { getWsBaseUrl } from '../../backendUrl';

export type LogStreamStatus = 'connecting' | 'live' | 'reconnecting' | 'denied';

export type LogMessage = Record<string, unknown>;

const WS_PATH = '/ws/logs/stream/';
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 15000;
// The server sends at least a heartbeat every 20 s - silence beyond this
// means a dead connection the browser hasn't noticed (sleep, proxy).
const WATCHDOG_MS = 45000;
// Close code of the consumer for users without access.
const DENIED_CODE = 4403;

const parseMessage = (raw: unknown): LogMessage | null => {
  try {
    return JSON.parse(String(raw)) as LogMessage;
  } catch {
    return null;
  }
};

type LogSocketCallbacks = {
  /** The current socket; null once closed for good. */
  onSocket: (ws: WebSocket | null) => void;
  onStatus: (status: LogStreamStatus) => void;
  onOpen: (ws: WebSocket) => void;
  onMessage: (data: LogMessage, ws: WebSocket) => void;
};

/** The log socket with its reconnect backoff and dead-connection watchdog. */
class LogSocketConnection {
  private disposed = false;
  private attempt = 0;
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private readonly callbacks: LogSocketCallbacks;

  constructor(callbacks: LogSocketCallbacks) {
    this.callbacks = callbacks;
  }

  private armWatchdog(ws: WebSocket) {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => ws.close(), WATCHDOG_MS);
  }

  private readonly onClose = (event: CloseEvent) => {
    clearTimeout(this.watchdog);
    if (this.disposed) {
      return;
    }
    if (event.code === DENIED_CODE) {
      this.callbacks.onStatus('denied');
      return;
    }
    this.callbacks.onStatus('reconnecting');
    const delay = Math.min(RECONNECT_MIN_MS * 2 ** this.attempt, RECONNECT_MAX_MS);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(this.connect, delay);
  };

  readonly connect = () => {
    if (this.disposed) {
      return;
    }
    const ws = new WebSocket(getWsBaseUrl().concat(WS_PATH));
    this.socket = ws;
    this.callbacks.onSocket(ws);
    ws.onopen = () => {
      this.attempt = 0;
      this.callbacks.onStatus('live');
      this.armWatchdog(ws);
      this.callbacks.onOpen(ws);
    };
    ws.onmessage = (event) => {
      this.armWatchdog(ws);
      const data = parseMessage(event.data);
      if (data) {
        this.callbacks.onMessage(data, ws);
      }
    };
    ws.onclose = this.onClose;
  };

  // Back online / tab visible again: don't wait for the backoff.
  readonly reconnectNow = () => {
    if (!this.disposed && (!this.socket || this.socket.readyState === WebSocket.CLOSED)) {
      clearTimeout(this.reconnectTimer);
      this.attempt = 0;
      this.connect();
    }
  };

  dispose() {
    this.disposed = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.watchdog);
    this.callbacks.onSocket(null);
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close();
    }
  }
}

/**
 * Keeps the log socket connected: reconnects with backoff - at once when the
 * browser is back online or the tab visible again - and closes a dead
 * connection (no message within WATCHDOG_MS). A denied connection
 * (DENIED_CODE) isn't retried. Returns the cleanup.
 */
export const keepLogSocketConnected = (callbacks: LogSocketCallbacks) => {
  const connection = new LogSocketConnection(callbacks);
  connection.connect();
  window.addEventListener('online', connection.reconnectNow);
  document.addEventListener('visibilitychange', connection.reconnectNow);
  return () => {
    window.removeEventListener('online', connection.reconnectNow);
    document.removeEventListener('visibilitychange', connection.reconnectNow);
    connection.dispose();
  };
};
