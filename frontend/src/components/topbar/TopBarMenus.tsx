import { useTranslation } from 'react-i18next';
import {
  Archive,
  Eye,
  InfoCircle,
  PersonGear,
  Rulers,
} from 'react-bootstrap-icons';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { PRIVACY_POLICY_URL } from '../privacy/consent';
import { useConsent } from '../privacy/ConsentProvider';
import { isDemoUser } from '../../main/demo';
import { repeatedTestId } from '../../testIds';
import useReadingUnit, { nextReadingUnit } from '../device/useReadingUnit';
import { saveProfileLanguage } from './useTopBarProfile';

const LANGUAGES: { code: 'de' | 'en'; label: string }[] = [
  { code: 'de', label: 'DE' },
  { code: 'en', label: 'EN' },
];

/** Staff: view the portal as a normal user - and back. */
export const ViewAsUserPill = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => auth.setViewAsUser(!auth.viewAsUser)}
      title={
        auth.viewAsUser
          ? t('topbar_view_as_staff')
          : t('topbar_view_as_user_title')
      }
      aria-label={
        auth.viewAsUser ? t('topbar_view_as_staff') : t('topbar_view_as_user')
      }
      className={
        auth.viewAsUser ? 'topbar-pill topbar-pill--accent' : 'topbar-pill'
      }
      data-testid="topbar-view-as-user"
    >
      {auth.viewAsUser ? <PersonGear size={16} /> : <Eye size={16} />}
      <span className="topbar-pill-label">
        {auth.viewAsUser ? t('topbar_view_as_staff') : t('topbar_view_as_user')}
      </span>
    </button>
  );
};

/** Staff: archived measurements shown or hidden in every view. */
export const ArchivedPill = ({
  hideArchived,
  busy,
  onToggle,
}: {
  hideArchived: boolean;
  busy: boolean;
  onToggle: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={busy}
      aria-pressed={!hideArchived}
      title={t('topbar_archived_title')}
      aria-label={
        hideArchived ? t('topbar_archived_hidden') : t('topbar_archived_shown')
      }
      className={
        hideArchived ? 'topbar-pill topbar-pill--muted' : 'topbar-pill'
      }
      data-testid="topbar-archived-toggle"
    >
      <Archive size={16} />
      <span className="topbar-pill-label">
        {hideArchived
          ? t('topbar_archived_hidden')
          : t('topbar_archived_shown')}
      </span>
    </button>
  );
};

/** Staff only: readings in mV or Ω instead of the ratio to the threshold. */
export const ReadingUnitPill = () => {
  const { t } = useTranslation();
  const readingUnit = useReadingUnit();
  if (!readingUnit.canSwitch) {
    return null;
  }
  return (
    <button
      type="button"
      onClick={() => readingUnit.setUnit(nextReadingUnit(readingUnit.unit))}
      title={t('topbar_reading_unit_title')}
      aria-label={t('topbar_reading_unit_title')}
      className={
        readingUnit.unit === 'ratio'
          ? 'topbar-pill'
          : 'topbar-pill topbar-pill--accent'
      }
      data-testid="topbar-reading-unit"
      data-unit={readingUnit.unit}
    >
      <Rulers size={16} />
      <span className="topbar-pill-label">
        {t(`topbar_reading_unit_${readingUnit.unit}`)}
      </span>
    </button>
  );
};

type PopoverProps = {
  open: boolean;
  /** Opens/closes this popover - and closes the other one. */
  onToggle: () => void;
  onClose: () => void;
};

/** The company info with the privacy policy and the cookie settings. */
export const InfoMenu = ({ open, onToggle, onClose }: PopoverProps) => {
  const { t } = useTranslation();
  const { openSettings } = useConsent();
  return (
    <div className="topbar-anchor">
      <button
        type="button"
        onClick={onToggle}
        title={t('topbar_info_title')}
        aria-label={t('topbar_info_title')}
        className="topbar-pill topbar-pill--icon"
        data-testid="topbar-info"
      >
        <InfoCircle size={16} />
      </button>
      {open && (
        <div
          className="topbar-popover topbar-popover--info"
          data-testid="topbar-info-popover"
        >
          {t('topbar_info_company')}
          <div className="topbar-info-links">
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="topbar-info-link"
              data-testid="topbar-privacy-link"
            >
              {t('consent_privacy_policy')}
            </a>
            <button
              type="button"
              onClick={() => {
                onClose();
                openSettings();
              }}
              className="topbar-text-button"
              data-testid="topbar-privacy-settings"
            >
              {t('consent_open_settings')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/** The portal language - for signed-in users also the profile's. */
export const LanguageMenu = ({ open, onToggle, onClose }: PopoverProps) => {
  const auth = useAuth();
  const { i18n } = useTranslation();
  const currentLang =
    (i18n.language || 'de').slice(0, 2).toLowerCase() === 'en' ? 'en' : 'de';
  const choose = (code: 'de' | 'en') => {
    void i18n.changeLanguage(code);
    onClose();
    // Also the language of the user's mails and messenger
    // messages (UserProfile.language) - not for the read-only demo.
    if (auth.user && !isDemoUser(auth.user)) {
      saveProfileLanguage(auth, code);
    }
  };
  return (
    <div className="topbar-anchor">
      <button
        type="button"
        onClick={onToggle}
        className="topbar-pill"
        data-testid="topbar-language"
      >
        {currentLang.toUpperCase()}
      </button>
      {open && (
        <div
          className="topbar-popover topbar-popover--lang"
          data-testid="topbar-language-menu"
        >
          {LANGUAGES.map((language) => (
            <button
              key={language.code}
              type="button"
              onClick={() => choose(language.code)}
              className={
                currentLang === language.code
                  ? 'topbar-lang-item topbar-lang-item--active'
                  : 'topbar-lang-item'
              }
              {...repeatedTestId('topbar-language-option', language.code)}
            >
              {language.code === 'de' ? 'Deutsch' : 'English'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
