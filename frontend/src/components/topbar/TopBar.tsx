import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DoorOpen } from 'react-bootstrap-icons';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { UserProfileModal } from '../../main/UserProfile.tsx';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import { isDemoUser } from '../../main/demo';
import useDemoHeartbeat from '../../main/useDemoHeartbeat';
import {
  ArchivedPill,
  InfoMenu,
  LanguageMenu,
  ReadingUnitPill,
  ViewAsUserPill,
} from './TopBarMenus';
import ReportBugButton from './ReportBugButton';
import { useTopBarProfile } from './useTopBarProfile';
import './TopBar.css';

/** The info and language popovers - one open at a time, closed by a click elsewhere. */
const useTopBarPopovers = () => {
  const [infoOpen, setInfoOpen] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClickAway = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setInfoOpen(false);
        setLangOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickAway);
    return () => document.removeEventListener('mousedown', onClickAway);
  }, []);
  const info = {
    open: infoOpen,
    onToggle: () => {
      setInfoOpen((open) => !open);
      setLangOpen(false);
    },
    onClose: () => setInfoOpen(false),
  };
  const language = {
    open: langOpen,
    onToggle: () => {
      setLangOpen((open) => !open);
      setInfoOpen(false);
    },
    onClose: () => setLangOpen(false),
  };
  return { containerRef, info, language };
};

/** "Mein Konto": the avatar and the name. */
const AccountButton = ({
  name,
  initials,
  onClick,
}: {
  name: string;
  initials: string;
  onClick: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      title={t('topbar_account_title')}
      aria-label={`${t('topbar_account_title')}: ${name}`}
      className="topbar-account"
      data-testid="topbar-account"
    >
      <span className="topbar-avatar">{initials || '?'}</span>
      <span className="topbar-username" data-testid="topbar-username">
        {name}
      </span>
    </button>
  );
};

const LogoutButton = ({ onClick }: { onClick: () => void }) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      title={t('topbar_logout')}
      aria-label={t('topbar_logout')}
      className="topbar-pill topbar-pill--icon"
      data-testid="topbar-logout"
    >
      <DoorOpen size={16} />
    </button>
  );
};

/** Against misclicks (trade fair screens): logging out asks first. */
const LogoutDialog = ({
  show,
  onCancel,
}: {
  show: boolean;
  onCancel: () => void;
}) => {
  const auth = useAuth();
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      testId="topbar-logout-dialog"
      show={show}
      danger={false}
      title={t('topbar_logout_confirm_title')}
      message={t('topbar_logout_confirm_text')}
      confirmLabel={t('topbar_logout')}
      cancelLabel={t('tfa_cancel')}
      onCancel={onCancel}
      onConfirm={() => {
        onCancel();
        auth.logoutAction();
      }}
    />
  );
};

const TopBar = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const profile = useTopBarProfile();
  const { containerRef, info, language } = useTopBarPopovers();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  // The top bar is on every portal page - it carries the demo's activity
  // heartbeat (a no-op for everyone else).
  useDemoHeartbeat();

  return (
    <div ref={containerRef} className="topbar" data-testid="topbar">
      {isDemoUser(auth.user) && (
        <span
          title={t('demo_subtitle')}
          className="topbar-demo-badge"
          data-testid="topbar-demo-badge"
        >
          {t('demo_badge')}
        </span>
      )}
      {auth.canViewAsUser && <ViewAsUserPill />}
      {auth.canViewAsUser &&
        !auth.viewAsUser &&
        profile.hideArchived !== null && (
          <ArchivedPill
            hideArchived={profile.hideArchived}
            busy={profile.archivedBusy}
            onToggle={profile.toggleArchived}
          />
        )}
      <ReadingUnitPill />
      {/* Floating at the bottom right (a portal) - the top bar is on every portal page. */}
      <ReportBugButton />
      <InfoMenu {...info} />
      <LanguageMenu {...language} />
      <AccountButton
        name={profile.name}
        initials={profile.initials}
        onClick={() => setProfileOpen(true)}
      />
      <LogoutButton onClick={() => setLogoutOpen(true)} />
      <UserProfileModal
        show={profileOpen}
        onHide={() => {
          setProfileOpen(false);
          // Again after Mein Konto closed: the name may have changed there.
          profile.loadProfile();
        }}
      />
      <LogoutDialog show={logoutOpen} onCancel={() => setLogoutOpen(false)} />
    </div>
  );
};

export default TopBar;
