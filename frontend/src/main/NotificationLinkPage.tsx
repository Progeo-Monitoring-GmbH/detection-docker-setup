import { Link, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import AuthPage, { AuthLinks, authButtonClass } from '../components/auth/AuthPage';
import {
  kindTextsOf,
  type LinkAction,
  type LinkInfo,
  useNotificationLink,
} from './useNotificationLink';

/** The link's action: ?action=acknowledge|unsubscribe. */
const actionOf = (params: URLSearchParams): LinkAction =>
  params.get('action') === 'unsubscribe' ? 'unsubscribe' : 'acknowledge';

/** What the page says before the button (`done`: the action was just taken). */
const introOf = (t: TFunction, info: LinkInfo, action: LinkAction, done: string) => {
  if (action === 'unsubscribe') {
    return info.unsubscribed && !done
      ? t('notification_link_already_unsubscribed')
      : t('notification_link_unsubscribe_intro', { kind: t(kindTextsOf(info.kind).kind), project: info.project_nr });
  }
  const texts = kindTextsOf(info.kind);
  return info.state === 'resolved' ? t(texts.resolved) : t(texts.intro);
};

/**
 * Target of the acknowledge / unsubscribe links in notification mails
 * (/notification/<token>?action=acknowledge|unsubscribe, backend
 * helper/notification_cases.py). Loading the page only reads what the link is
 * about - the action itself needs the button: mail scanners open every link
 * of a mail and must neither acknowledge an alarm nor unsubscribe anybody.
 * No login - the token from the mail is the key.
 */
const NotificationLinkPage = () => {
  const { token } = useParams();
  const [params] = useSearchParams();
  const { t } = useTranslation();
  const { info, invalid, busy, error, done, action, run, switchToUnsubscribe } =
    useNotificationLink(token, actionOf(params));

  if (invalid) {
    return (
      <AuthPage title={t('notification_link_title')} testId="page-notification-link">
        <p className="auth-muted" data-testid="notification-link-invalid">{t('notification_link_invalid')}</p>
        <AuthLinks>
          <Link to="/login" data-testid="auth-back-to-login">{t('auth_back_to_login')}</Link>
        </AuthLinks>
      </AuthPage>
    );
  }

  if (!info) {
    return <AuthPage title={t('notification_link_title')} testId="page-notification-link" />;
  }

  const unsubscribing = action === 'unsubscribe';
  const kindLabel = t(kindTextsOf(info.kind).kind);
  const canAct = !done && (unsubscribing ? !info.unsubscribed : info.state !== 'resolved');
  const buttonLabel = unsubscribing ? t('notification_link_unsubscribe_button') : t(kindTextsOf(info.kind).button);

  return (
    <AuthPage title={t('notification_link_title')} testId="page-notification-link">
      <p className="auth-muted" data-testid="notification-link-case">
        {kindLabel} · {t('notification_link_project', { nr: info.project_nr, name: info.project_name })}
        <br />
        {t('notification_link_case', { number: info.case_number })}
      </p>
      {done ? (
        <p data-testid="notification-link-done">{done}</p>
      ) : (
        <p className="auth-muted" data-testid="notification-link-intro">{introOf(t, info, action, done)}</p>
      )}
      {error && <p className="auth-error" data-testid="notification-link-error">{error}</p>}
      {canAct && (
        <button
          type="button"
          disabled={busy}
          onClick={run}
          className={authButtonClass(busy, unsubscribing, 'auth-button--block')}
          data-testid="notification-link-submit"
        >
          {buttonLabel}
        </button>
      )}
      <AuthLinks>
        {!unsubscribing && !info.unsubscribed && (
          <button
            type="button"
            className="btn btn-link p-0"
            onClick={switchToUnsubscribe}
            data-testid="notification-link-switch-unsubscribe"
          >
            {t('notification_link_switch_unsubscribe')}
          </button>
        )}
        <Link to="/login" data-testid="auth-back-to-login">{t('notification_link_to_portal')}</Link>
      </AuthLinks>
    </AuthPage>
  );
};

export default NotificationLinkPage;
