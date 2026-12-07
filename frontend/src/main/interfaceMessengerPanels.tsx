import { useCallback, useEffect, useState } from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { errorReason, showErrorBar, showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { useRequest } from '../hooks/useRequest';
import { childTestId, repeatedTestId } from '../testIds';
import { BusyLabel } from './interfaceParts';
import './LocationInterfaceTab.css';

type SignalLogin = { id?: string; name?: string | null; state?: string | null };

/**
 * Which Signal number the bridge sends from, and linking one: the backend
 * starts the bridge's QR login, the code is scanned in the Signal app of
 * ProGeo's phone (Settings -> Linked devices), a background task waits for it.
 */
export const SignalLinkPanel = ({ canEdit }: { canEdit: boolean }) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  // The bridge's answer: its logins, or why it couldn't tell.
  const { data: status, error: statusRequestError, reload: reloadStatus } = useRequest<{
    logins: SignalLogin[] | null;
    error: string | null;
  }>('/v1/interface/messenger/signal/status/', {
    auth,
    transform: (body) => ({
      logins: (body?.status?.logins || null) as SignalLogin[] | null,
      error: body?.error || null,
    }),
  });
  const logins = status?.logins ?? null;
  const statusError = statusRequestError ? errorReason(statusRequestError) : (status?.error ?? null);
  const loadStatus = useCallback(() => void reloadStatus(), [reloadStatus]);
  const [link, setLink] = useState<{ login_id: string; qr: string; instructions?: string } | null>(null);
  const [linkState, setLinkState] = useState<{ state: string; error?: string } | null>(null);
  const [starting, setStarting] = useState(false);

  // While a QR code is shown: ask every 3 s whether it was scanned.
  useEffect(() => {
    if (!link || (linkState && linkState.state !== 'waiting')) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void axiosConfig.perform_get(
        auth,
        `/v1/interface/messenger/signal/link/${link.login_id}/`,
        (response) => {
          const state = response?.data?.link || { state: 'waiting' };
          setLinkState(state);
          if (state.state === 'linked') {
            showSuccessBar(enqueueSnackbar, 'Signal number linked.');
            setLink(null);
            loadStatus();
          }
        },
        () => {},
      );
    }, 3000);
    return () => window.clearInterval(timer);
  }, [auth, enqueueSnackbar, link, linkState, loadStatus]);

  const startLink = () => {
    setStarting(true);
    setLinkState(null);
    void axiosConfig.perform_post(
      auth,
      '/v1/interface/messenger/signal/link/',
      {},
      (response) => {
        setStarting(false);
        if (response?.data?.link) {
          setLink(response.data.link);
          setLinkState({ state: 'waiting' });
        } else {
          showErrorBar(enqueueSnackbar, `Could not start linking: ${response?.data?.error || '?'}`);
        }
      },
      (error) => {
        setStarting(false);
        showRequestError(enqueueSnackbar, 'Could not start linking', error);
      },
    );
  };

  return (
    <div className="mt-3 p-3 border rounded bg-light" data-testid="interface-signal-link">
      <div className="small fw-semibold mb-2">ProGeo&apos;s Signal number</div>
      {statusError ? (
        <div className="small text-danger text-break" data-testid="interface-signal-status-error">
          {statusError}
        </div>
      ) : logins === null ? (
        <div className="small text-muted" data-testid="interface-signal-loading">
          <Spinner size="sm" animation="border" className="me-1" /> Asking the bridge…
        </div>
      ) : logins.length === 0 ? (
        <div className="small text-muted" data-testid="interface-signal-not-linked">Not linked yet – Signal messages can&apos;t be sent.</div>
      ) : (
        <ul className="small mb-0 ps-3" data-testid="interface-signal-logins">
          {logins.map((login) => (
            <li key={login.id} {...repeatedTestId('interface-signal-login', login.id ?? login.name ?? '')}>
              {login.name || login.id} <span className="text-muted">({login.state || '?'})</span>
            </li>
          ))}
        </ul>
      )}
      {canEdit && !link && (
        <Button
          size="sm"
          variant="outline-primary"
          className="mt-2"
          onClick={startLink}
          disabled={starting}
          data-testid="interface-signal-link-start"
        >
          <BusyLabel busy={starting} busyText="Starting…">
            {logins && logins.length > 0 ? 'Link another number' : 'Link Signal number'}
          </BusyLabel>
        </Button>
      )}
      {link && (
        <div className="d-flex gap-3 mt-2 flex-wrap align-items-start" data-testid="interface-signal-qr">
          <img src={link.qr} alt="Signal QR code" width={180} height={180} />
          <div className="small interface-signal-hint">
            <div className="fw-semibold mb-1">Scan with ProGeo&apos;s Signal phone</div>
            Signal → Settings → Linked devices → Link new device. The code is
            valid for a few minutes.
            {linkState?.state === 'failed' && (
              <div className="text-danger mt-2 text-break" data-testid="interface-signal-link-error">{linkState.error || 'Linking failed.'}</div>
            )}
            <div className="mt-2">
              <Button
                size="sm"
                variant="outline-secondary"
                onClick={() => setLink(null)}
                data-testid="interface-signal-qr-close"
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

type WhatsAppWebhook = {
  url?: string;
  verify_token_set?: boolean;
  app_secret_set?: boolean;
  last_event_at?: string | null;
};

/**
 * The webhook Meta reports delivery results to (helper/whatsapp_webhook.py):
 * the callback URL to enter in the Meta app and whether the two env
 * secrets are set. A failed delivery then counts as bounced.
 */
export const WhatsAppWebhookPanel = () => {
  const auth = useAuth();
  const { data: webhook, error } = useRequest<WhatsAppWebhook>('/v1/interface/messenger/whatsapp/webhook/', {
    auth,
    transform: (body) => (body?.webhook || {}) as WhatsAppWebhook,
  });
  const flag = (set: boolean | undefined, name: string, key: string) => (
    <li data-testid={childTestId('interface-whatsapp-webhook', key)}>
      <code>{name}</code>:{' '}
      {set ? <span className="text-success fw-semibold">set</span> : <span className="text-danger fw-semibold">missing</span>}
    </li>
  );

  return (
    <div className="mt-3 p-3 border rounded bg-light" data-testid="interface-whatsapp-webhook">
      <div className="small fw-semibold mb-2">Delivery reports (webhook)</div>
      {error ? (
        <div className="small text-danger text-break">{errorReason(error)}</div>
      ) : !webhook ? (
        <div className="small text-muted">
          <Spinner size="sm" animation="border" className="me-1" /> Loading…
        </div>
      ) : (
        <div className="small">
          <div>
            Callback URL in the Meta app (WhatsApp → Configuration, field <code>messages</code>):{' '}
            <strong className="text-break" data-testid="interface-whatsapp-webhook-url">{webhook.url}</strong>
          </div>
          <ul className="mb-1 mt-1 ps-3">
            {flag(webhook.verify_token_set, 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', 'verify-token')}
            {flag(webhook.app_secret_set, 'WHATSAPP_APP_SECRET', 'app-secret')}
          </ul>
          <div className="text-muted" data-testid="interface-whatsapp-webhook-last">
            Last event:{' '}
            <strong>{webhook.last_event_at ? new Date(webhook.last_event_at).toLocaleString() : 'none yet'}</strong>
          </div>
        </div>
      )}
    </div>
  );
};
