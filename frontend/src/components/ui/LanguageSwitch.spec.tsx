// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lang = vi.hoisted(() => ({ current: 'de', changeLanguage: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ i18n: { language: lang.current, changeLanguage: lang.changeLanguage } }),
}));

const { default: LanguageSwitch, currentLanguage, takeChosenLanguage, CHOSEN_LANGUAGE_KEY } = await import('./LanguageSwitch');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sessionStorage.clear();
  lang.current = 'de';
  lang.changeLanguage.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('LanguageSwitch', () => {
  it('switches the language and remembers the explicit choice once', () => {
    act(() => root.render(<LanguageSwitch />));
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('DE');

    act(() => container.querySelector<HTMLButtonElement>('[data-test-key="en"]')!.click());

    expect(lang.changeLanguage).toHaveBeenCalledWith('en');
    expect(sessionStorage.getItem(CHOSEN_LANGUAGE_KEY)).toBe('en');
    expect(takeChosenLanguage()).toBe('en');
    expect(takeChosenLanguage()).toBeNull();
  });

  it('offers German and English only', () => {
    act(() => root.render(<LanguageSwitch />));
    expect([...container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['DE', 'EN']);
  });

  it('marks no option on a Dutch page and still takes a stored Dutch choice', () => {
    lang.current = 'nl';
    act(() => root.render(<LanguageSwitch />));
    expect(container.querySelector('[aria-pressed="true"]')).toBeNull();

    sessionStorage.setItem(CHOSEN_LANGUAGE_KEY, 'nl');
    expect(takeChosenLanguage()).toBe('nl');
  });

  it('forgets a stored value that is not a portal language', () => {
    sessionStorage.setItem(CHOSEN_LANGUAGE_KEY, 'fr');
    expect(takeChosenLanguage()).toBeNull();
    expect(sessionStorage.getItem(CHOSEN_LANGUAGE_KEY)).toBeNull();
  });

  it('maps browser languages to de, en or nl', () => {
    expect(currentLanguage('en-GB')).toBe('en');
    expect(currentLanguage('nl-BE')).toBe('nl');
    expect(currentLanguage('de-AT')).toBe('de');
    // A language the portal does not have: English, like the texts then.
    expect(currentLanguage('fr')).toBe('en');
    expect(currentLanguage(undefined)).toBe('en');
  });
});
