import { VaultApiError } from '../../../src/main/vault/vaultApi';
import { codeOf } from '../../../src/main/vault/vaultMessages';

/**
 * The popup's texts, German and English by the browser's language. Its own
 * small table: the portal's locale files carry every page of the portal.
 * The error texts say what the portal says for the same code.
 */

const en = {
  title: 'ProGeo Vault',
  loading: 'Loading…',
  retry: 'Try again',
  open_portal: 'Open the password manager',
  sign_out: 'Log out',
  lock: 'Lock',

  login_title: 'Log in to the portal',
  login_username: 'User name or e-mail',
  login_password: 'Password',
  login_otp: 'Two-factor code',
  login_submit: 'Log in',
  login_credentials: 'User name or password is wrong.',
  login_otp_required: 'Enter the code of your authenticator app.',
  login_otp_invalid: 'The code is wrong or was used already.',
  login_throttled: 'Too many failed attempts – try again in {minutes} min.',
  login_error: 'The login did not work.',

  blocked_two_factor:
    'The password manager needs two-factor authentication. Set it up in the portal first.',
  blocked_not_enrolled:
    'Your vault is not set up yet. Choose your master password in the portal first.',

  unlock_title: 'Unlock vault',
  unlock_text: 'Enter your master password. It stays in this browser.',
  unlock_password: 'Master password',
  unlock_submit: 'Unlock',
  unlock_progress: 'Deriving the key…',
  locked_by_idle: 'Locked after a time without activity.',
  locked_by_server:
    'The vault was locked – it ran out, was locked elsewhere or after an alarm (then you received an e-mail).',
  notice_failed:
    'Since your last unlock the master password was entered incorrectly {count} time(s). If that was not you, someone is signed in with your login – change your login password.',
  notice_new_device:
    'This extension unlocked your vault for the first time. An e-mail about it was sent to your address.',
  notice_last_unlock: 'Last unlocked:',
  notice_this_device: 'this extension',
  notice_other_device: 'another browser',
  notice_unknown_browser: 'unknown browser',

  page_none:
    'Logins can only be filled into https pages. Open the login page and click the extension again.',
  offers_for: 'Logins for',
  offers_none: 'No login is saved for this site.',
  offers_none_hint: 'Save it in the portal with this page’s address.',
  fill: 'Fill',
  vault_personal: 'Personal',
  no_username: 'no user name',
  fill_moved: 'The tab shows another page now. Nothing was filled.',
  fill_no_field: 'No login form was found on this page.',
  fill_no_access: 'The browser does not allow extensions on this page.',
  fill_username_only:
    'Only the user name was filled – this page asks for the password in a second step. Click the extension again there.',

  keys_changed_title: 'Changed keys',
  keys_changed_text:
    'The server shows other keys for user {user} than this extension knows. Vaults this person handed to you are not used until you have compared the new fingerprint with them.',
  keys_known: 'Known',
  keys_shown: 'New',
  keys_accept: 'Compared – accept',

  error_unknown: 'That did not work.',
  error_other: 'That did not work: {reason}',
  error_network: 'The server cannot be reached.',
  error_impersonation:
    'The password manager is not available while you act as another user.',
  error_not_found: 'Not found – it may have been deleted.',
  error_permission_required: 'You lack the right to use the password manager.',
  error_two_factor_required: 'Two-factor authentication is needed first.',
  error_unlock_failed: 'Wrong master password.',
  error_unlock_throttled:
    'Too many wrong master passwords – try again in {minutes} min.',
  error_vault_locked: 'The vault is locked.',
  error_bad_ciphertext:
    'This does not decrypt: it was changed, moved or mixed up on the server.',
  error_bad_keys:
    'Your keys do not open with what the server sent. Nothing was unlocked.',
  error_keys_mismatch:
    'The server shows other public keys than yours. Nothing was unlocked.',
  error_weak_kdf:
    'The server asked for a key derivation that is too weak. This browser refuses it – tell an administrator.',
};

type Key = keyof typeof en;

const de: Record<Key, string> = {
  title: 'ProGeo Tresor',
  loading: 'Lädt…',
  retry: 'Erneut versuchen',
  open_portal: 'Passwort-Manager öffnen',
  sign_out: 'Abmelden',
  lock: 'Sperren',

  login_title: 'Am Portal anmelden',
  login_username: 'Benutzername oder E-Mail',
  login_password: 'Passwort',
  login_otp: 'Zwei-Faktor-Code',
  login_submit: 'Anmelden',
  login_credentials: 'Benutzername oder Passwort ist falsch.',
  login_otp_required: 'Geben Sie den Code Ihrer Authenticator-App ein.',
  login_otp_invalid: 'Der Code ist falsch oder wurde bereits verwendet.',
  login_throttled:
    'Zu viele Fehlversuche – versuchen Sie es in {minutes} min erneut.',
  login_error: 'Die Anmeldung hat nicht funktioniert.',

  blocked_two_factor:
    'Der Passwort-Manager braucht die Zwei-Faktor-Authentifizierung. Richten Sie sie zuerst im Portal ein.',
  blocked_not_enrolled:
    'Ihr Tresor ist noch nicht eingerichtet. Wählen Sie zuerst im Portal Ihr Hauptpasswort.',

  unlock_title: 'Tresor entsperren',
  unlock_text: 'Geben Sie Ihr Hauptpasswort ein. Es bleibt in diesem Browser.',
  unlock_password: 'Hauptpasswort',
  unlock_submit: 'Entsperren',
  unlock_progress: 'Schlüssel wird abgeleitet…',
  locked_by_idle: 'Nach längerer Inaktivität gesperrt.',
  locked_by_server:
    'Der Tresor wurde gesperrt – abgelaufen, an anderer Stelle gesperrt oder nach einem Alarm (dann haben Sie eine E-Mail erhalten).',
  notice_failed:
    'Seit Ihrer letzten Entsperrung wurde das Hauptpasswort {count}-mal falsch eingegeben. Waren Sie das nicht, ist jemand mit Ihrem Login angemeldet – ändern Sie Ihr Login-Passwort.',
  notice_new_device:
    'Diese Erweiterung hat Ihren Tresor zum ersten Mal entsperrt. Darüber wurde eine E-Mail an Ihre Adresse geschickt.',
  notice_last_unlock: 'Zuletzt entsperrt:',
  notice_this_device: 'diese Erweiterung',
  notice_other_device: 'anderer Browser',
  notice_unknown_browser: 'unbekannter Browser',

  page_none:
    'Zugangsdaten lassen sich nur in https-Seiten einfügen. Öffnen Sie die Anmeldeseite und klicken Sie die Erweiterung erneut an.',
  offers_for: 'Zugangsdaten für',
  offers_none: 'Für diese Seite sind keine Zugangsdaten gespeichert.',
  offers_none_hint: 'Speichern Sie sie im Portal mit der Adresse dieser Seite.',
  fill: 'Einfügen',
  vault_personal: 'Persönlich',
  no_username: 'kein Benutzername',
  fill_moved:
    'Der Tab zeigt inzwischen eine andere Seite. Nichts wurde eingefügt.',
  fill_no_field: 'Auf dieser Seite wurde kein Anmeldeformular gefunden.',
  fill_no_access: 'Der Browser lässt auf dieser Seite keine Erweiterungen zu.',
  fill_username_only:
    'Nur der Benutzername wurde eingefügt – diese Seite fragt das Passwort in einem zweiten Schritt ab. Klicken Sie die Erweiterung dort erneut an.',

  keys_changed_title: 'Geänderte Schlüssel',
  keys_changed_text:
    'Der Server zeigt für Nutzer {user} andere Schlüssel, als diese Erweiterung kennt. Tresore, die Ihnen diese Person übergeben hat, werden nicht verwendet, bis Sie den neuen Fingerabdruck mit ihr verglichen haben.',
  keys_known: 'Bekannt',
  keys_shown: 'Neu',
  keys_accept: 'Verglichen – übernehmen',

  error_unknown: 'Das hat nicht funktioniert.',
  error_other: 'Das hat nicht funktioniert: {reason}',
  error_network: 'Der Server ist nicht erreichbar.',
  error_impersonation:
    'Der Passwort-Manager steht nicht zur Verfügung, solange Sie als anderer Nutzer handeln.',
  error_not_found: 'Nicht gefunden – möglicherweise wurde es gelöscht.',
  error_permission_required:
    'Ihnen fehlt das Recht, den Passwort-Manager zu nutzen.',
  error_two_factor_required:
    'Dafür ist zuerst die Zwei-Faktor-Authentifizierung nötig.',
  error_unlock_failed: 'Falsches Hauptpasswort.',
  error_unlock_throttled:
    'Zu viele falsche Hauptpasswörter – versuchen Sie es in {minutes} min erneut.',
  error_vault_locked: 'Der Tresor ist gesperrt.',
  error_bad_ciphertext:
    'Das lässt sich nicht entschlüsseln: Es wurde auf dem Server verändert, verschoben oder vertauscht.',
  error_bad_keys:
    'Ihre Schlüssel lassen sich mit dem, was der Server gesendet hat, nicht öffnen. Es wurde nichts entsperrt.',
  error_keys_mismatch:
    'Der Server zeigt andere öffentliche Schlüssel als Ihre. Es wurde nichts entsperrt.',
  error_weak_kdf:
    'Der Server verlangt eine zu schwache Schlüsselableitung. Dieser Browser lehnt das ab – informieren Sie einen Administrator.',
};

const TABLES = { en, de };

export type Language = keyof typeof TABLES;

export const languageOf = (browserLanguage: string | undefined): Language =>
  (browserLanguage ?? '').toLowerCase().startsWith('de') ? 'de' : 'en';

export type Translate = (
  key: Key,
  values?: Record<string, string | number>,
) => string;

export const translator =
  (language: Language): Translate =>
  (key, values = {}) =>
    TABLES[language][key].replace(/\{(\w+)\}/g, (whole, name: string) =>
      name in values ? String(values[name]) : whole,
    );

const minutesOf = (seconds: number) => Math.max(1, Math.ceil(seconds / 60));

/** What the user reads when the server or the client says no. */
export const errorText = (t: Translate, error: unknown): string => {
  const code = codeOf(error);
  const key = `error_${code}`;
  if (code && key in en) {
    const seconds =
      error instanceof VaultApiError
        ? Number(error.data?.retry_after ?? 0) || 0
        : 0;
    return t(key as Key, { minutes: minutesOf(seconds) });
  }
  const reason = error instanceof Error ? error.message : '';
  return reason ? t('error_other', { reason }) : t('error_unknown');
};

/** The text for a login that was refused. */
export const loginText = (
  t: Translate,
  outcome: { reason: string; seconds?: number },
): string => {
  switch (outcome.reason) {
    case 'credentials':
      return t('login_credentials');
    case 'otp_required':
      return t('login_otp_required');
    case 'otp_invalid':
      return t('login_otp_invalid');
    case 'throttled':
      return t('login_throttled', { minutes: minutesOf(outcome.seconds ?? 0) });
    case 'network':
      return t('error_network');
    default:
      return t('login_error');
  }
};
