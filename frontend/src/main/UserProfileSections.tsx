import { Modal } from 'react-bootstrap';
import {
  ArrowRepeat,
  Envelope,
  Grid3x3GapFill,
  Key,
  QrCode,
  ShieldLock,
  X,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import LabeledInput from '../components/ui/kit/LabeledInput';
import PillButton from '../components/ui/kit/PillButton';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PasswordStrengthMeter from '../components/ui/PasswordStrengthMeter';
import PhoneInput from '../components/ui/PhoneInput';
import TwoFactorSettings from './TwoFactorSettings';
import PatternLoginSettings from './PatternLoginSettings';
import { LANGUAGES } from '../components/ui/LanguageSwitch';
import type {
  AccessRequest,
  DeleteAccount,
  PasswordForm,
  PasswordLink,
  PasswordMode,
  ProfileForm,
  ProfileQrCode,
} from './userProfileHooks';

/* The sections and dialogs of the "Mein Konto" drawer (UserProfile.tsx). */

const KEY_ICON = <Key size={15} aria-hidden="true" />;

const PASSWORD_MODE_BUTTON: Record<PasswordMode, { testId: string; label: string }> = {
  change: { testId: 'user-profile-change-password', label: 'profile_change_password' },
  set: { testId: 'user-profile-set-password', label: 'profile_set_password' },
};

/** The sticky head: the title, the user's name (once loaded) and the close button. */
export const ProfileHead = ({
  name,
  onClose,
}: {
  name: string;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="profile-head">
      <div>
        <div className="profile-title">{t('profile_title')}</div>
        {name && (
          <div className="profile-subtitle" data-testid="user-profile-name">
            {name}
          </div>
        )}
      </div>
      <div className="profile-spacer" />
      <button
        type="button"
        onClick={onClose}
        aria-label={t('profile_close')}
        className="profile-close"
        data-testid="user-profile-close"
      >
        <X size={16} />
      </button>
    </div>
  );
};

/** The sticky foot: save the contact data, close. */
export const ProfileFoot = ({
  form,
  onClose,
}: {
  form: ProfileForm;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="profile-foot">
      <PillButton
        variant="accent"
        onClick={form.save}
        disabled={form.saving || form.loading}
        testId="user-profile-save"
        label={form.saving ? t('profile_saving') : t('profile_save_settings')}
      />
      <PillButton
        variant="surface"
        onClick={onClose}
        testId="user-profile-footer-close"
        label={t('profile_close')}
      />
    </div>
  );
};

export const ContactSection = ({
  form,
  canEditEmail,
}: {
  form: ProfileForm;
  canEditEmail: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <section data-testid="user-profile-contact">
      <div className="profile-section-label">
        {t('profile_section_contact')}
      </div>
      <div className="profile-grid">
        <LabeledInput
          label={t('profile_first_name')}
          value={form.firstName}
          onChange={form.setFirstName}
          testId="user-profile-first-name"
        />
        <LabeledInput
          label={t('profile_last_name')}
          value={form.lastName}
          onChange={form.setLastName}
          testId="user-profile-last-name"
        />
        <div className="profile-span-2">
          <LabeledInput
            label={t('profile_email')}
            value={form.email}
            onChange={canEditEmail ? form.setEmail : undefined}
            readOnly={!canEditEmail}
            testId="user-profile-email"
          />
        </div>
        <div className="profile-span-2">
          <PhoneInput
            label={t('profile_mobile')}
            value={form.mobile}
            onChange={form.setMobile}
            testId="user-profile-mobile"
          />
        </div>
        <label className="profile-field">
          <span className="progeo-field-label">{t('profile_language')}</span>
          <select
            value={form.language}
            onChange={(event) => form.setLanguage(event.target.value)}
            className="progeo-control"
            data-testid="user-profile-language"
          >
            {LANGUAGES.map((option) => (
              <option key={option.code} value={option.code}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
};

/** The form toggle for one password mode (staff / superusers). */
const PasswordModeButton = ({
  mode,
  password,
  disabled,
}: {
  mode: PasswordMode;
  password: PasswordForm;
  disabled?: boolean;
}) => {
  const { t } = useTranslation();
  const open = password.passwordMode === mode;
  return (
    <PillButton
      variant="surface"
      className={open ? 'profile-action--open' : undefined}
      onClick={() => password.togglePasswordMode(mode)}
      disabled={disabled}
      ariaExpanded={open}
      testId={PASSWORD_MODE_BUTTON[mode].testId}
      icon={KEY_ICON}
      label={t(PASSWORD_MODE_BUTTON[mode].label)}
    />
  );
};

type AccessSectionProps = {
  isDemo: boolean;
  passwordByMail: boolean;
  form: ProfileForm;
  password: PasswordForm;
  link: PasswordLink;
  onRequest: () => void;
};

/** The password button: a mailed link (normal users) or the form. */
const PasswordButton = ({
  passwordByMail,
  form,
  password,
  link,
}: Omit<AccessSectionProps, 'isDemo' | 'onRequest'>) => {
  const { t } = useTranslation();
  if (passwordByMail) {
    return (
      <PillButton
        variant="surface"
        onClick={link.sendPasswordLink}
        disabled={link.linkSending || !form.email}
        testId="user-profile-password-link"
        icon={KEY_ICON}
        label={
          link.linkSending
            ? t('profile_password_link_sending')
            : t(form.hasUsablePassword ? 'profile_change_password' : 'profile_set_password')
        }
      />
    );
  }
  return form.hasUsablePassword ? (
    <PasswordModeButton mode="change" password={password} />
  ) : (
    <PasswordModeButton
      mode="set"
      password={password}
      disabled={!form.twoFactorEnabled}
    />
  );
};

/** The hint below the password button, if any. */
const PasswordHint = ({
  passwordByMail,
  form,
  link,
}: Pick<AccessSectionProps, 'passwordByMail' | 'form' | 'link'>) => {
  const { t } = useTranslation();
  if (passwordByMail) {
    return (
      <div className="profile-hint" data-testid="user-profile-password-link-hint">
        {link.linkSentTo ? (
          <span data-testid="user-profile-password-link-sent">
            {t('profile_password_link_sent_hint', { email: link.linkSentTo })}
          </span>
        ) : (
          t('profile_password_link_hint')
        )}
      </div>
    );
  }
  if (form.hasUsablePassword) {
    return null;
  }
  return (
    <div className="profile-hint" data-testid="user-profile-set-password-hint">
      {form.twoFactorEnabled
        ? t('profile_set_password_hint')
        : t('profile_set_password_needs_2fa')}
    </div>
  );
};

/**
 * The open password form: the proof (password or 2FA code) and the new one.
 * A real form with the account's name and autocomplete tokens - that is what
 * makes the browser offer to update its saved password.
 */
const PasswordPanel = ({
  password,
  twoFactorEnabled,
}: {
  password: PasswordForm;
  twoFactorEnabled: boolean;
}) => {
  const { t } = useTranslation();
  const isChange = password.passwordMode === 'change';
  return (
    <form
      className="profile-password-panel"
      data-testid="user-profile-password-panel"
      onSubmit={(event) => {
        event.preventDefault();
        password.changePassword();
      }}
    >
      <input
        type="text"
        value={password.loginName}
        readOnly
        autoComplete="username"
        tabIndex={-1}
        aria-hidden="true"
        className="visually-hidden"
        data-testid="user-profile-password-username"
      />
      {isChange ? (
        <LabeledInput
          label={t('profile_current_password')}
          value={password.currentPassword}
          onChange={password.setCurrentPassword}
          type="password"
          autoComplete="current-password"
          testId="user-profile-current-password"
        />
      ) : (
        <LabeledInput
          label={t('tfa_code')}
          value={password.passwordCode}
          onChange={password.setPasswordCode}
          autoComplete="one-time-code"
          testId="user-profile-password-code"
        />
      )}
      {isChange && twoFactorEnabled && (
        <button
          type="button"
          className="btn btn-link p-0 text-start profile-link-button"
          onClick={() => password.togglePasswordMode('set')}
          data-testid="user-profile-forgot-password-2fa"
        >
          {t('profile_forgot_password_2fa')}
        </button>
      )}
      <LabeledInput
        label={t('profile_new_password')}
        value={password.newPassword}
        onChange={password.setNewPassword}
        type="password"
        autoComplete="new-password"
        testId="user-profile-new-password"
      />
      <PasswordStrengthMeter
        password={password.newPassword}
        testId="user-profile-password"
      />
      <LabeledInput
        label={t('profile_confirm_password')}
        value={password.newPasswordConfirm}
        onChange={password.setNewPasswordConfirm}
        type="password"
        autoComplete="new-password"
        testId="user-profile-confirm-password"
      />
      <PillButton
        variant="accent"
        type="submit"
        disabled={password.isSavingPassword || !password.isPasswordInputValid}
        testId="user-profile-save-password"
        label={
          password.isSavingPassword
            ? t('profile_saving')
            : t('profile_save_password')
        }
      />
    </form>
  );
};

export const AccessSection = (props: AccessSectionProps) => {
  const { t } = useTranslation();
  const { isDemo, password, form, onRequest } = props;
  return (
    <section data-testid="user-profile-access">
      <div className="profile-section-label">{t('profile_section_access')}</div>
      <div className="profile-actions">
        {!isDemo && (
          <PillButton
            variant="surface"
            onClick={onRequest}
            testId="user-profile-request-access"
            icon={<Envelope size={15} aria-hidden="true" />}
            label={t('profile_request_access')}
          />
        )}
        <PasswordButton {...props} />
      </div>
      <PasswordHint {...props} />
      {password.passwordMode && (
        <PasswordPanel
          password={password}
          twoFactorEnabled={form.twoFactorEnabled}
        />
      )}
    </section>
  );
};

export const TwoFactorSection = ({
  enabled,
  onOpen,
}: {
  enabled: boolean;
  onOpen: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <section data-testid="user-profile-two-factor">
      <div className="profile-section-label">{t('tfa_title')}</div>
      <div className="profile-status-row">
        <span
          className={
            enabled ? 'profile-status profile-status--on' : 'profile-status'
          }
          data-testid="user-profile-two-factor-status"
        >
          {enabled ? t('tfa_status_on') : t('tfa_status_off')}
        </span>
      </div>
      <div className="profile-actions">
        <PillButton
          variant="surface"
          onClick={onOpen}
          testId="user-profile-two-factor-open"
          icon={<ShieldLock size={15} aria-hidden="true" />}
          label={enabled ? t('tfa_manage_button') : t('tfa_setup_button')}
        />
      </div>
    </section>
  );
};

/** Login by drawing a pattern - only where the installation offers it. */
export const PatternLoginSection = ({
  set,
  onOpen,
}: {
  set: boolean;
  onOpen: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <section data-testid="user-profile-pattern-login">
      <div className="profile-section-label">{t('pattern_title')}</div>
      <div className="profile-status-row">
        <span
          className={set ? 'profile-status profile-status--on' : 'profile-status'}
          data-testid="user-profile-pattern-login-status"
        >
          {set ? t('pattern_status_on') : t('pattern_status_off')}
        </span>
      </div>
      <div className="profile-actions">
        <PillButton
          variant="surface"
          onClick={onOpen}
          testId="user-profile-pattern-login-open"
          icon={<Grid3x3GapFill size={15} aria-hidden="true" />}
          label={set ? t('pattern_manage_button') : t('pattern_setup_button')}
        />
      </div>
    </section>
  );
};

export const QrCodeSection = ({ qr }: { qr: ProfileQrCode }) => {
  const { t } = useTranslation();
  return (
    <section data-testid="user-profile-qr-code">
      <div className="profile-section-label">{t('profile_qr_code_title')}</div>
      <div className="profile-actions">
        <PillButton
          variant="surface"
          onClick={qr.toggleQrCode}
          disabled={qr.qrCodeLoading}
          testId="user-profile-qr-code-button"
          icon={<QrCode size={15} aria-hidden="true" />}
          label={qr.qrCodeLabel()}
        />
        {qr.qrCodeExists && (
          <PillButton
            variant="surface"
            onClick={() => qr.setQrRevokeOpen(true)}
            disabled={qr.qrCodeLoading || qr.qrRevoking}
            testId="user-profile-qr-code-revoke"
            icon={<ArrowRepeat size={15} aria-hidden="true" />}
            label={t('profile_qr_code_revoke')}
          />
        )}
      </div>
      {qr.qrCode && (
        <>
          <img
            src={qr.qrCode}
            alt={t('profile_qr_code_alt')}
            className="profile-qr-code"
            data-testid="user-profile-qr-code-image"
          />
          <div className="profile-hint">{t('profile_qr_code_hint')}</div>
        </>
      )}
    </section>
  );
};

export const DeleteAccountSection = ({ onOpen }: { onOpen: () => void }) => {
  const { t } = useTranslation();
  return (
    <section data-testid="user-profile-delete-account">
      <div className="profile-delete-title">{t('profile_delete_account')}</div>
      <div className="profile-delete-hint">
        {t('profile_delete_account_hint')}
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="profile-delete-button"
        data-testid="user-profile-delete-account-button"
      >
        {t('profile_delete_account')}
      </button>
    </section>
  );
};

const RequestAccessDialog = ({ request }: { request: AccessRequest }) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      testId="user-profile-request-access-dialog"
      show={request.requestOpen}
      danger={false}
      title={t('profile_request_access')}
      confirmLabel={t('profile_request_access_send')}
      cancelLabel={t('tfa_cancel')}
      confirming={request.requestSending}
      confirmDisabled={!request.requestProject.trim()}
      onCancel={() => request.setRequestOpen(false)}
      onConfirm={request.sendRequest}
      message={
        <div className="profile-dialog-form">
          <p className="profile-dialog-text">
            {t('profile_request_access_intro')}
          </p>
          <LabeledInput
            label={t('profile_request_access_project')}
            value={request.requestProject}
            onChange={request.setRequestProject}
            testId="user-profile-request-access-project"
          />
          <label className="progeo-field">
            <span className="progeo-field-label">
              {t('profile_request_access_message')} ({t('access_optional')})
            </span>
            <textarea
              rows={3}
              value={request.requestMessage}
              onChange={(event) => request.setRequestMessage(event.target.value)}
              className="progeo-control profile-textarea"
              data-testid="user-profile-request-access-message"
            />
          </label>
        </div>
      }
    />
  );
};

const DeleteAccountDialog = ({ del }: { del: DeleteAccount }) => {
  const { t } = useTranslation();
  const needsCode = del.deleteNeedsCode;
  return (
    <ConfirmDialog
      testId="user-profile-delete-account-dialog"
      show={del.deleteOpen}
      title={t('profile_delete_account_confirm_title')}
      confirmLabel={t('profile_delete_account_confirm')}
      cancelLabel={t('tfa_cancel')}
      confirming={del.deleting}
      confirmDisabled={del.deleteNeedsProof && !del.deleteProof.trim()}
      onCancel={() => del.setDeleteOpen(false)}
      onConfirm={del.deleteAccount}
      message={
        <div className="profile-dialog-form">
          <p className="profile-dialog-text">
            {t('profile_delete_account_confirm_text')}
          </p>
          {del.deleteNeedsProof && (
            <LabeledInput
              label={needsCode ? t('tfa_code') : t('profile_current_password')}
              value={del.deleteProof}
              onChange={del.setDeleteProof}
              type={needsCode ? 'text' : 'password'}
              autoComplete={needsCode ? 'one-time-code' : 'current-password'}
              testId="user-profile-delete-account-proof"
            />
          )}
        </div>
      }
    />
  );
};

type ProfileDialogsProps = {
  request: AccessRequest;
  qr: ProfileQrCode;
  del: DeleteAccount;
  twoFactorOpen: boolean;
  onTwoFactorClose: () => void;
  onTwoFactorEnabledChange: (enabled: boolean) => void;
  patternOpen: boolean;
  onPatternClose: () => void;
  onPatternSetChange: (set: boolean) => void;
  /** The user has a password - asked before a pattern is stored. */
  hasUsablePassword: boolean;
};

/** The dialogs sit above the drawer; clicks inside must not close it. */
export const ProfileDialogs = ({
  request,
  qr,
  del,
  twoFactorOpen,
  onTwoFactorClose,
  onTwoFactorEnabledChange,
  patternOpen,
  onPatternClose,
  onPatternSetChange,
  hasUsablePassword,
}: ProfileDialogsProps) => {
  const { t } = useTranslation();
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <RequestAccessDialog request={request} />

      <ConfirmDialog
        testId="user-profile-qr-code-revoke-dialog"
        show={qr.qrRevokeOpen}
        title={t('profile_qr_code_revoke_title')}
        confirmLabel={t('profile_qr_code_revoke_confirm')}
        cancelLabel={t('tfa_cancel')}
        confirming={qr.qrRevoking}
        onCancel={() => qr.setQrRevokeOpen(false)}
        onConfirm={qr.revokeQrCode}
        message={
          <p className="profile-dialog-text">
            {t('profile_qr_code_revoke_text')}
          </p>
        }
      />

      <DeleteAccountDialog del={del} />

      {/* A portal - React still bubbles its clicks up to the backdrop. */}
      <Modal
        show={twoFactorOpen}
        onHide={onTwoFactorClose}
        centered
        className="profile-two-factor-modal"
        data-testid="user-profile-two-factor-dialog"
      >
        <Modal.Header closeButton>
          <Modal.Title className="profile-title">{t('tfa_title')}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <TwoFactorSettings onEnabledChange={onTwoFactorEnabledChange} />
        </Modal.Body>
      </Modal>

      <Modal
        show={patternOpen}
        onHide={onPatternClose}
        centered
        className="profile-two-factor-modal"
        data-testid="user-profile-pattern-login-dialog"
      >
        <Modal.Header closeButton>
          <Modal.Title className="profile-title">{t('pattern_title')}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <PatternLoginSettings needsPassword={hasUsablePassword} onSetChange={onPatternSetChange} />
        </Modal.Body>
      </Modal>
    </div>
  );
};
