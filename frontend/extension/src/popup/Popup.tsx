import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import Alert from 'react-bootstrap/Alert';
import Badge from 'react-bootstrap/Badge';
import Button from 'react-bootstrap/Button';
import Form from 'react-bootstrap/Form';
import ListGroup from 'react-bootstrap/ListGroup';
import ProgressBar from 'react-bootstrap/ProgressBar';
import Spinner from 'react-bootstrap/Spinner';
import type { UnlockActivity } from '../../../src/main/vault/vaultApi';
import { groupedFingerprint } from '../../../src/main/vault/vaultMessages';
import type { KeyChange, PopupController, State } from './controller';
import {
  errorText,
  type Language,
  loginText,
  type Translate,
  translator,
} from './messages';

/**
 * The popup of the extension: log in, unlock, pick the login for the page
 * of the current tab. What it does is in controller.ts; nothing secret is
 * ever shown here - a password goes from the vault into the page's field,
 * not onto this screen.
 */

type Props = {
  controller: PopupController;
  language: Language;
  /** Open the portal's password manager in a new tab. */
  openPortal: () => void;
  /** Close the popup - after a login was filled. */
  close: () => void;
};

type ViewProps<View extends State['view']> = Props & {
  t: Translate;
  state: Extract<State, { view: View }>;
};

const Footer = ({
  children,
  openPortal,
  t,
}: {
  children?: ReactNode;
  openPortal: () => void;
  t: Translate;
}) => (
  <div className="vault-popup-footer">
    {children}
    <Button
      variant="link"
      size="sm"
      onClick={openPortal}
      data-testid="vault-popup-portal"
    >
      {t('open_portal')}
    </Button>
  </div>
);

const SignOut = ({
  controller,
  t,
}: Pick<Props, 'controller'> & { t: Translate }) => (
  <Button
    variant="outline-secondary"
    size="sm"
    onClick={() => void controller.signOut()}
    data-testid="vault-popup-sign-out"
  >
    {t('sign_out')}
  </Button>
);

const LoginView = ({ controller, state, t }: ViewProps<'login'>) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const outcome = await controller.signIn(username, password, otp);
    // On success the view changes and this form is gone.
    if (!outcome.ok) {
      setBusy(false);
      setOtp('');
      setMessage(loginText(t, outcome));
    }
  };

  return (
    <Form onSubmit={submit} data-testid="vault-popup-login">
      <h2 className="vault-popup-heading">{t('login_title')}</h2>
      <Form.Group className="mb-2" controlId="vault-popup-username">
        <Form.Label>{t('login_username')}</Form.Label>
        <Form.Control
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="username"
          autoFocus
          required
        />
      </Form.Group>
      <Form.Group className="mb-2" controlId="vault-popup-password">
        <Form.Label>{t('login_password')}</Form.Label>
        <Form.Control
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          required
        />
      </Form.Group>
      {state.needsOtp && (
        <Form.Group className="mb-2" controlId="vault-popup-otp">
          <Form.Label>{t('login_otp')}</Form.Label>
          <Form.Control
            value={otp}
            onChange={(event) => setOtp(event.target.value)}
            autoComplete="one-time-code"
            inputMode="numeric"
            autoFocus
            required
          />
        </Form.Group>
      )}
      {message && (
        <Alert variant="warning" data-testid="vault-popup-message">
          {message}
        </Alert>
      )}
      <Button type="submit" disabled={busy} className="w-100">
        {t('login_submit')}
      </Button>
    </Form>
  );
};

const BlockedView = ({
  controller,
  openPortal,
  state,
  t,
}: ViewProps<'blocked'>) => (
  <div data-testid="vault-popup-blocked">
    <Alert variant={state.reason === 'error' ? 'danger' : 'info'}>
      {state.reason === 'two_factor' && t('blocked_two_factor')}
      {state.reason === 'not_enrolled' && t('blocked_not_enrolled')}
      {state.reason === 'error' && errorText(t, state.error)}
    </Alert>
    <Footer openPortal={openPortal} t={t}>
      <Button
        variant="primary"
        size="sm"
        onClick={() => void controller.start()}
      >
        {t('retry')}
      </Button>
      <SignOut controller={controller} t={t} />
    </Footer>
  </div>
);

const LockedView = ({
  controller,
  openPortal,
  state,
  t,
}: ViewProps<'locked'>) => {
  const [password, setPassword] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    setProgress(0);
    try {
      await controller.unlock(password, setProgress);
    } catch (error) {
      setMessage(errorText(t, error));
      setProgress(null);
    }
    setPassword('');
  };

  return (
    <Form onSubmit={submit} data-testid="vault-popup-locked">
      <h2 className="vault-popup-heading">{t('unlock_title')}</h2>
      {state.lockedBy && (
        <Alert variant="secondary">
          {t(state.lockedBy === 'idle' ? 'locked_by_idle' : 'locked_by_server')}
        </Alert>
      )}
      <p className="vault-popup-hint">{t('unlock_text')}</p>
      <Form.Group className="mb-2" controlId="vault-popup-master">
        <Form.Label>{t('unlock_password')}</Form.Label>
        <Form.Control
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          // Not for the browser's password store: that is what this replaces.
          autoComplete="off"
          autoFocus
          required
          disabled={progress !== null}
        />
      </Form.Group>
      {progress !== null && (
        <ProgressBar
          className="mb-2"
          now={Math.round(progress * 100)}
          label={t('unlock_progress')}
          visuallyHidden
        />
      )}
      {message && (
        <Alert variant="warning" data-testid="vault-popup-message">
          {message}
        </Alert>
      )}
      <Button type="submit" disabled={progress !== null} className="w-100">
        {t('unlock_submit')}
      </Button>
      <Footer openPortal={openPortal} t={t}>
        <SignOut controller={controller} t={t} />
      </Footer>
    </Form>
  );
};

const KeyChangeAlert = ({
  change,
  controller,
  t,
}: {
  change: KeyChange;
  controller: PopupController;
  t: Translate;
}) => (
  <Alert variant="warning" data-testid="vault-popup-keys-changed">
    <Alert.Heading className="vault-popup-heading">
      {t('keys_changed_title')}
    </Alert.Heading>
    <p>{t('keys_changed_text', { user: `#${change.userId}` })}</p>
    <dl className="vault-popup-fingerprints">
      <dt>{t('keys_known')}</dt>
      <dd>{groupedFingerprint(change.known)}</dd>
      <dt>{t('keys_shown')}</dt>
      <dd>{groupedFingerprint(change.shown.fingerprint)}</dd>
    </dl>
    <Button
      variant="outline-dark"
      size="sm"
      onClick={() => void controller.acceptKeys(change)}
    >
      {t('keys_accept')}
    </Button>
  </Alert>
);

/**
 * The unlock before this one - and, loud, the wrong master passwords since:
 * whoever can try one is logged in with the user's login already.
 */
const UnlockNotice = ({
  language,
  notice,
  t,
}: {
  language: Language;
  notice: UnlockActivity | null;
  t: Translate;
}) => {
  if (!notice) {
    return null;
  }
  const last = notice.last_unlock;
  return (
    <>
      {notice.failed_unlocks > 0 && (
        <Alert variant="warning" data-testid="vault-popup-notice-failed">
          {t('notice_failed', { count: notice.failed_unlocks })}
        </Alert>
      )}
      {notice.new_device && (
        <Alert variant="info" data-testid="vault-popup-notice-new">
          {t('notice_new_device')}
        </Alert>
      )}
      {last && (
        <p className="vault-popup-notice" data-testid="vault-popup-notice-last">
          {t('notice_last_unlock')}{' '}
          <strong>{new Date(last.time * 1000).toLocaleString(language)}</strong>{' '}
          · {last.browser ?? t('notice_unknown_browser')} (
          {t(last.this_device ? 'notice_this_device' : 'notice_other_device')})
          {last.ip && ` · IP ${last.ip}`}
        </p>
      )}
    </>
  );
};

const UnlockedView = ({
  close,
  controller,
  language,
  openPortal,
  state,
  t,
}: ViewProps<'unlocked'>) => {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const fill = async (offerId: string) => {
    setBusy(true);
    setMessage('');
    try {
      const outcome = await controller.fill(offerId);
      if (!outcome.ok) {
        setMessage(t(`fill_${outcome.reason}`));
      } else if (outcome.password) {
        close();
        return;
      } else {
        setMessage(t('fill_username_only'));
      }
    } catch (error) {
      setMessage(errorText(t, error));
    }
    setBusy(false);
  };

  return (
    <div data-testid="vault-popup-unlocked">
      <UnlockNotice language={language} notice={state.notice} t={t} />
      {state.changes.map((change) => (
        <KeyChangeAlert
          key={change.userId}
          change={change}
          controller={controller}
          t={t}
        />
      ))}
      {state.page ? (
        <>
          <p className="vault-popup-site">
            {t('offers_for')} <strong>{state.page.host}</strong>
          </p>
          {state.offers.length === 0 && (
            <Alert variant="light" data-testid="vault-popup-none">
              {t('offers_none')} {t('offers_none_hint')}
            </Alert>
          )}
          <ListGroup className="mb-2">
            {state.offers.map((offer) => (
              <ListGroup.Item
                key={offer.id}
                className="vault-popup-offer"
                data-testid="vault-popup-offer"
              >
                <div className="vault-popup-offer-text">
                  <strong>{offer.name}</strong>
                  <span className="vault-popup-offer-user">
                    {offer.username || t('no_username')}
                  </span>
                </div>
                <Badge bg="secondary">
                  {offer.vault ?? t('vault_personal')}
                </Badge>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void fill(offer.id)}
                >
                  {t('fill')}
                </Button>
              </ListGroup.Item>
            ))}
          </ListGroup>
        </>
      ) : (
        <Alert variant="info" data-testid="vault-popup-no-page">
          {t('page_none')}
        </Alert>
      )}
      {message && (
        <Alert variant="warning" data-testid="vault-popup-message">
          {message}
        </Alert>
      )}
      <Footer openPortal={openPortal} t={t}>
        <Button
          variant="outline-primary"
          size="sm"
          onClick={() => void controller.lock()}
          data-testid="vault-popup-lock"
        >
          {t('lock')}
        </Button>
        <SignOut controller={controller} t={t} />
      </Footer>
    </div>
  );
};

export const Popup = (props: Props) => {
  const { controller, language } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const t = useMemo(() => translator(language), [language]);

  useEffect(() => {
    void controller.start();
  }, [controller]);

  return (
    <main className="vault-popup">
      <header className="vault-popup-header">
        <h1>{t('title')}</h1>
        {'username' in state && state.username && (
          <span className="vault-popup-user">{state.username}</span>
        )}
      </header>
      {state.view === 'loading' && (
        <div className="vault-popup-loading" data-testid="vault-popup-loading">
          <Spinner animation="border" size="sm" /> {t('loading')}
        </div>
      )}
      {state.view === 'login' && <LoginView {...props} state={state} t={t} />}
      {state.view === 'blocked' && (
        <BlockedView {...props} state={state} t={t} />
      )}
      {state.view === 'locked' && <LockedView {...props} state={state} t={t} />}
      {state.view === 'unlocked' && (
        <UnlockedView {...props} state={state} t={t} />
      )}
    </main>
  );
};
