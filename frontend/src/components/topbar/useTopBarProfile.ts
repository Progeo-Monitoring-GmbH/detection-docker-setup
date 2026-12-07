import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { displayName } from '../../main/UserProfile.tsx';
import { isDemoUser } from '../../main/demo';
import { languageCode, takeChosenLanguage } from '../ui/LanguageSwitch';

type Profile = {
  first_name?: unknown;
  last_name?: unknown;
  username?: unknown;
};

/** The avatar's letters: first and last name's initials, else the login name's first two. */
const profileInitials = (data: Profile) => {
  const parts = [data.first_name, data.last_name]
    .map((part) => String(part || '').trim())
    .filter(Boolean);
  return (
    parts.length
      ? parts.map((part) => part[0]).join('')
      : String(data.username || '').slice(0, 2)
  ).toUpperCase();
};

/** Saves the user's language (mails, messenger messages) - fire and forget. */
export const saveProfileLanguage = (
  auth: Parameters<typeof axiosConfig.perform_post>[0],
  language: string,
) =>
  void axiosConfig.perform_post(
    auth,
    '/v1/user/language/',
    { language },
    () => {},
    () => {},
  );

/**
 * Staff only: archived measurements hidden in every view (null: not staff /
 * not loaded) - stored on the server (ProgeoMeasurement.shows_archived).
 */
const useArchivedSwitch = () => {
  const auth = useAuth();
  const [hideArchived, setHideArchived] = useState<boolean | null>(null);
  const [archivedBusy, setArchivedBusy] = useState(false);
  // The views load their measurements once - a reload shows them with or without the archived ones.
  const toggleArchived = () => {
    if (hideArchived === null || archivedBusy) {
      return;
    }
    setArchivedBusy(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/archived_measurements/',
      { hide: !hideArchived },
      () => window.location.reload(),
      () => setArchivedBusy(false),
    );
  };
  return { hideArchived, setHideArchived, archivedBusy, toggleArchived };
};

/**
 * The signed-in user's profile for the top bar: name, initials, the staff's
 * archived-measurements switch - and the profile language, applied once.
 */
export const useTopBarProfile = () => {
  const auth = useAuth();
  const { i18n } = useTranslation();
  const [name, setName] = useState('');
  const [initials, setInitials] = useState('');
  const { setHideArchived, ...archived } = useArchivedSwitch();
  // The profile language is applied once per page load - unless a language
  // was just chosen on the login page (that one wins and is saved).
  const languageSynced = useRef(false);

  // Again after Mein Konto closed: the name may have changed there.
  const loadProfile = () => {
    // Shared with the Matrix banner's request for the same profile.
    void axiosConfig.perform_get_shared(
      auth,
      '/v1/user/profile/',
      (response) => {
        const data = response?.data || {};
        // First and last name - the login name only when both are empty.
        setName(displayName(data));
        setInitials(profileInitials(data));
        const hide = response?.data?.hide_archived_measurements;
        setHideArchived(typeof hide === 'boolean' ? hide : null);
        // Another device or browser: the portal follows the language saved in
        // the profile (the one of the mails and messenger messages, too).
        if (!languageSynced.current) {
          languageSynced.current = true;
          const saved = data.language_saved ? String(data.language || '') : '';
          if (
            languageCode(saved) === saved &&
            !(i18n.language || '').startsWith(saved)
          ) {
            void i18n.changeLanguage(saved);
          }
        }
      },
      () => {},
    );
  };

  useEffect(() => {
    loadProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A language chosen on the login page becomes the profile language (mails,
  // messenger) once signed in - once, then the top bar's switch takes over.
  useEffect(() => {
    if (!auth.user || isDemoUser(auth.user)) {
      return;
    }
    const chosen = takeChosenLanguage();
    if (chosen) {
      languageSynced.current = true;
      saveProfileLanguage(auth, chosen);
    }
  }, [auth]);

  return { name, initials, ...archived, loadProfile };
};
