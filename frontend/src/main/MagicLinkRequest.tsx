import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import EmailRequestPage from '../components/auth/EmailRequestPage';
import { rememberChatForward } from './chatForward';

/**
 * "Anmeldelink per E-Mail" (/login/link): the backend mails a one-time login
 * link if the address belongs to an account. The page always shows the same
 * confirmation, so it doesn't reveal which addresses are registered. Asked
 * for by the chat app, the link goes back there (chatForward.ts).
 */
const MagicLinkRequest = () => {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const [openedAt] = useState(() => Date.now());
  return (
    <EmailRequestPage
      endpoint="/api/auth-support/login-link/"
      title={t('magic_link_title')}
      intro={t('magic_link_intro')}
      submitLabel={t('magic_link_submit')}
      sentText={t('magic_link_sent_text')}
      onSent={() => rememberChatForward(searchParams.get('forward'), openedAt)}
      testId="page-magic-link-request"
    />
  );
};

export default MagicLinkRequest;
