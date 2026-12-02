import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import { QA_CHECKED_EVENT, QA_UPDATED_EVENT, type QaUpdate } from './qaScoreboardData';
import { connectQaSocket, createAwardPoller } from './qaAwardSocket';
import { useLatestRef } from '../components/ui/useLatestRef';

/** How often new points are looked for while the live socket is down. */
const QA_POLL_MS = 60_000;

/**
 * The live side of the readiness scoreboard for staff - mounted once in App
 * (through QaAwardToasts, which loads this chunk for staff only),
 * renders nothing:
 *
 * - the websocket /ws/qa/ (backend QaScoreboardConsumer): every change of
 *   the points is passed on as QA_UPDATED_EVENT (the scoreboard reloads);
 * - the toast of points just earned (POST /v1/qa/notifications/ - each
 *   once): right away when the socket names the user, after a checklist
 *   check (QA_CHECKED_EVENT), when the tab becomes visible again - and every
 *   minute while the socket is down.
 *
 * Staff only - also in "show as normal user"; not while logged in as a customer.
 */
const QaAwardToastsLive = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const active = Boolean(auth.token) && auth.canViewAsUser;
  const userId = (auth.user as { user_id?: number } | null)?.user_id ?? null;
  // The latest auth / t for the timer and listeners (registered once per activation).
  const latest = useLatestRef({ auth, t, enqueueSnackbar, userId });

  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const poll = createAwardPoller(latest);
    const socket = connectQaSocket({
      // Changes while the socket was down: looked for once.
      onOpen: poll,
      onUpdate: (update) => {
        window.dispatchEvent(
          new CustomEvent<QaUpdate>(QA_UPDATED_EVENT, { detail: update }),
        );
        const me = latest.current.userId;
        if (me != null && update.user_ids.includes(me)) {
          poll();
        }
      },
    });

    poll();
    // The fallback while the socket is down (no channel layer, proxy, ...).
    const timer = window.setInterval(() => !socket.isOpen() && poll(), QA_POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && poll();
    // A checklist check: points found by it come right away (the socket
    // tells too, but the toast must not wait for a reconnect).
    const onChecked = () => poll();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(QA_CHECKED_EVENT, onChecked);
    return () => {
      window.clearInterval(timer);
      socket.close();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(QA_CHECKED_EVENT, onChecked);
    };
  }, [active, latest]);

  return null;
};

export default QaAwardToastsLive;
