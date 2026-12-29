import { useState } from 'react';
import { QrCode } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import PillButton from '../components/ui/kit/PillButton';
import { useMatrixPromoAudience } from './MatrixPromoBanner';
import MatrixSetupModal, { type MatrixAccount } from './MatrixSetupModal';

/**
 * The ProGeo chat in Mein Konto: the permanent way to the login QR code for
 * Element X - the banner on the notifications tab (MatrixPromoBanner) is gone
 * once it was closed or the chat is the primary channel, but a new phone needs
 * a code then, too. For the banner's audience.
 */
const MatrixChatSection = ({
  account,
  onAccountChange,
}: {
  account: MatrixAccount;
  onAccountChange: (account: MatrixAccount) => void;
}) => {
  const { t } = useTranslation();
  const audience = useMatrixPromoAudience();
  const [open, setOpen] = useState(false);
  const inUse = Boolean(account.connected_at || account.primary);

  if (!audience) {
    return null;
  }

  return (
    <section data-testid="user-profile-chat">
      <div className="profile-section-label">{t('profile_section_chat')}</div>
      <div className="profile-actions">
        <PillButton
          variant="surface"
          onClick={() => setOpen(true)}
          testId="user-profile-chat-open"
          icon={<QrCode size={15} aria-hidden="true" />}
          label={inUse ? t('profile_chat_show_qr') : t('matrix_setup_open')}
        />
      </div>
      <div className="profile-hint">{t('profile_chat_hint')}</div>
      <MatrixSetupModal
        show={open}
        // The app is installed already: straight to the login code.
        initialStep={inUse ? 2 : 1}
        onHide={() => setOpen(false)}
        account={account}
        onConnected={(connectedAt) => onAccountChange({ ...account, connected_at: connectedAt })}
        onPrimary={() => onAccountChange({ ...account, primary: true })}
      />
    </section>
  );
};

export default MatrixChatSection;
