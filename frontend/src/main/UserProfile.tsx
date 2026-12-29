import React from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import { isDemoUser } from './demo';
import MatrixChatSection from './MatrixChatSection';
import {
  useAccessRequest,
  useDeleteAccount,
  usePasswordForm,
  usePasswordLink,
  useProfileForm,
  useProfileQrCode,
} from './userProfileHooks';
import {
  AccessSection,
  ContactSection,
  DeleteAccountSection,
  ProfileFoot,
  ProfileHead,
  ProfileDialogs,
  PatternLoginSection,
  QrCodeSection,
  TwoFactorSection,
} from './UserProfileSections';
import './UserProfile.css';

/** "Erika Muster" - the user's name, else the login name. */
export const displayName = (user: {
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
}) =>
  [user.first_name, user.last_name]
    .map((part) => (part || '').trim())
    .filter(Boolean)
    .join(' ') ||
  user.username ||
  '';

type UserProfileModalProps = {
  show: boolean;
  onHide: () => void;
};

/**
 * "Mein Konto" account drawer, ported from the Portal v2 mockup
 * (ProGeo Portal v2.dc.html ~line 1215) - a right-side sliding panel.
 *
 * - The head shows the user's name (first + last, else the login name).
 * - Contact data: name, e-mail, mobile (PhoneInput, stored as E.164) and the
 *   language of the portal, the mails and the messenger messages.
 * - Access: "request access to another project" (a form mailed to the
 *   ProGeo staff, /v1/user/request-access/) and the password - buttons.
 * - Two-factor authentication: one button opens the setup dialog
 *   (TwoFactorSettings, with the current-password step).
 * - Login by pattern (only where the installation offers it,
 *   PATTERN_LOGIN_ENABLED): one button opens PatternLoginSettings.
 * - ProGeo chat: one button opens the setup dialog with the login QR code for
 *   Element X (MatrixChatSection).
 * - Delete account: self-service with a confirmation dialog that asks for
 *   the password (or a 2FA code for users without one).
 */
export const UserProfileModal = ({ show, onHide }: UserProfileModalProps) => {
  const auth = useAuth();
  const { hasPermission } = usePermissions();
  const { t } = useTranslation();

  const qr = useProfileQrCode();
  const form = useProfileForm(onHide, (data) =>
    qr.resetQrCode(Boolean(data.qr_code_exists)),
  );
  const password = usePasswordForm(form.loginName, () =>
    form.setHasUsablePassword(true),
  );
  const link = usePasswordLink(form.email);
  const request = useAccessRequest();
  const del = useDeleteAccount(
    form.hasUsablePassword,
    form.twoFactorEnabled,
    onHide,
  );
  const [twoFactorOpen, setTwoFactorOpen] = React.useState(false);
  const [patternOpen, setPatternOpen] = React.useState(false);

  const canEditEmail = hasPermission('module_profile_mail_edit');
  const canShowQrCode = hasPermission('module_profile_qr_code');
  // The demo user keeps nothing - no 2FA, password, request or deletion of its own.
  const isDemo = isDemoUser(auth.user);
  // Normal users change the password with a link mailed to them
  // (/v1/user/password/link/) instead of the current one - staff and
  // superusers (also while viewing as a normal user) keep the form.
  const passwordByMail = !isDemo && !auth.canViewAsUser;

  // Only on opening: a 2FA change swaps the tokens (new auth object) - a
  // reload then would replace the drawer's content and lose the recovery
  // codes that are shown only once.
  React.useEffect(() => {
    if (!show) {
      return;
    }
    password.resetPasswordForm();
    form.loadProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  if (!show) {
    return null;
  }

  const name = displayName({
    first_name: form.firstName,
    last_name: form.lastName,
    username: form.username,
  });

  return (
    <div
      onClick={onHide}
      className="profile-backdrop"
      data-testid="user-profile-backdrop"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="profile-drawer"
        data-testid="user-profile"
      >
        <ProfileHead
          name={form.loading ? '' : name}
          onClose={onHide}
        />

        {form.loading ? (
          <div
            className="d-flex align-items-center gap-2 text-muted py-4 px-4"
            data-testid="user-profile-loading"
          >
            <Spinner animation="border" size="sm" /> {t('profile_loading')}
          </div>
        ) : (
          <div className="profile-body">
            <ContactSection form={form} canEditEmail={canEditEmail} />
            <AccessSection
              isDemo={isDemo}
              passwordByMail={passwordByMail}
              form={form}
              password={password}
              link={link}
              onRequest={request.openRequest}
            />
            {!isDemo && (
              <>
                <TwoFactorSection
                  enabled={form.twoFactorEnabled}
                  onOpen={() => setTwoFactorOpen(true)}
                />
                {/* Also once it is switched off again - to remove the pattern. */}
                {(form.patternAvailable || form.patternSet) && (
                  <PatternLoginSection
                    set={form.patternSet}
                    onOpen={() => setPatternOpen(true)}
                  />
                )}
                {canShowQrCode && <QrCodeSection qr={qr} />}
                {form.matrixAccount && (
                  <MatrixChatSection
                    account={form.matrixAccount}
                    onAccountChange={form.setMatrixAccount}
                  />
                )}
                <DeleteAccountSection onOpen={del.openDelete} />
              </>
            )}
          </div>
        )}

        <ProfileFoot form={form} onClose={onHide} />
      </div>

      <ProfileDialogs
        request={request}
        qr={qr}
        del={del}
        twoFactorOpen={twoFactorOpen}
        onTwoFactorClose={() => setTwoFactorOpen(false)}
        onTwoFactorEnabledChange={form.setTwoFactorEnabled}
        patternOpen={patternOpen}
        onPatternClose={() => setPatternOpen(false)}
        onPatternSetChange={form.setPatternSet}
        hasUsablePassword={form.hasUsablePassword}
      />
    </div>
  );
};
