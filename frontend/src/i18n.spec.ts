// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentLanguage } from './components/ui/LanguageSwitch';

// The portal starts in the browser's language (i18next-browser-languagedetector
// reads navigator.languages): a visitor from the USA gets English, not the
// German of the company - German is no default for foreign browsers.

/** A fresh i18n instance, initialised as in a browser set to `languages`. */
const startIn = async (languages: string[]) => {
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(languages);
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(languages[0]);
  vi.resetModules();
  const { default: i18n, i18nReady } = await import('./i18n.jsx');
  await i18nReady;
  return i18n;
};

beforeEach(() => {
  // No language remembered from an earlier visit or choice.
  localStorage.clear();
  sessionStorage.clear();
  document.cookie = 'i18next=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('language of a first visit', () => {
  it.each([
    [['en-US', 'en'], 'en', 'Create Backup'],
    [['en-GB'], 'en', 'Create Backup'],
    [['de-DE', 'de'], 'de', 'Backup erstellen'],
    [['de-AT'], 'de', 'Backup erstellen'],
  ])('browser %j -> %s', async (languages, expected, text) => {
    const i18n = await startIn(languages);
    expect(i18n.resolvedLanguage).toBe(expected);
    expect(currentLanguage(i18n.resolvedLanguage)).toBe(expected);
    expect(i18n.t('backup_create')).toBe(text);
  });

  it('a user from the USA gets English, not German', async () => {
    const i18n = await startIn(['en-US']);
    expect(i18n.language).toBe('en-US');
    expect(i18n.resolvedLanguage).toBe('en');
    expect(i18n.t('backup_create')).toBe('Create Backup');
  });

  it("follows the browser's order of preference", async () => {
    const i18n = await startIn(['en-US', 'de-DE']);
    expect(i18n.resolvedLanguage).toBe('en');
  });

  it('a Dutch browser gets Dutch', async () => {
    const i18n = await startIn(['nl-NL']);
    expect(i18n.resolvedLanguage).toBe('nl');
  });

  it('a language the portal does not have falls back to English, not German', async () => {
    const i18n = await startIn(['fr-FR']);
    // resolvedLanguage is what the backend gets as Accept-Language.
    expect(i18n.resolvedLanguage).toBe('en');
    expect(i18n.t('backup_create')).toBe('Create Backup');
    // Switch, mails of the public pages and privacy policy: English, too.
    expect(currentLanguage(i18n.language)).toBe('en');
  });
});
