import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axiosConfig from '../axiosConfig';

export type LinkInfo = {
  kind: 'offline' | 'alarm';
  project_nr: number;
  project_name: string;
  case_number: string;
  state: 'open' | 'resolved';
  resolution: string;
  acknowledged: boolean;
  unsubscribed: boolean;
  address: string;
};

export type LinkAction = 'acknowledge' | 'unsubscribe';

/** The texts of a link per kind of notification. */
const KIND_TEXTS = {
  alarm: {
    kind: 'notification_kind_alarm',
    intro: 'notification_link_alarm_intro',
    resolved: 'notification_link_alarm_already_done',
    button: 'notification_link_alarm_button',
    done: 'notification_link_alarm_acknowledged',
  },
  offline: {
    kind: 'notification_kind_offline',
    intro: 'notification_link_offline_intro',
    resolved: 'notification_link_offline_resolved',
    button: 'notification_link_offline_button',
    done: 'notification_link_offline_acknowledged',
  },
} as const;

export const kindTextsOf = (kind: LinkInfo['kind']) =>
  kind === 'alarm' ? KIND_TEXTS.alarm : KIND_TEXTS.offline;

/**
 * What a notification link is about (read on load), and its action - taken
 * only on the button (NotificationLinkPage).
 */
export const useNotificationLink = (token: string | undefined, initialAction: LinkAction) => {
  const { t } = useTranslation();
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [invalid, setInvalid] = useState(!token);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<string>('');
  const [action, setAction] = useState<LinkAction>(initialAction);

  useEffect(() => {
    if (!token) {
      return;
    }
    void axiosConfig.perform_post(
      undefined,
      '/api/auth-support/notifications/check/',
      { token },
      (response) => setInfo(response.data as LinkInfo),
      () => setInvalid(true),
    );
  }, [token]);

  const run = () => {
    setBusy(true);
    setError('');
    const url = action === 'unsubscribe'
      ? '/api/auth-support/notifications/unsubscribe/'
      : '/api/auth-support/notifications/acknowledge/';
    void axiosConfig.perform_post(
      undefined,
      url,
      { token },
      (response) => {
        setBusy(false);
        const data = response.data as LinkInfo & { state?: string; recipients_left?: boolean };
        setInfo(data);
        setDone(t(action === 'unsubscribe' ? 'notification_link_unsubscribed' : kindTextsOf(data.kind).done));
      },
      (err) => {
        setBusy(false);
        setError(err?.response?.status === 429 ? t('auth_too_many_requests') : t('notification_link_failed'));
      },
    );
  };

  const switchToUnsubscribe = () => {
    setAction('unsubscribe');
    setDone('');
  };

  return { info, invalid, busy, error, done, action, run, switchToUnsubscribe };
};
