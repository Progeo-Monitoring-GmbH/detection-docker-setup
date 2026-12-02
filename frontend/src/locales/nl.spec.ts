import { describe, expect, it } from 'vitest';
import en from './en';
import nl from './nl';

/** {{placeholders}}, $t(nested) keys and <0>components</0> of a text, sorted. */
const markers = (text: string) => (text.match(/\{\{[^}]+\}\}|\$t\([^)]*\)|<\/?\d+>/g) ?? []).sort();

const lineBreaks = (text: string) => text.split('\n').length - 1;

describe('Dutch UI texts', () => {
  const entries = Object.entries(nl) as [keyof typeof en, string][];

  it('cover the customer pages', () => {
    expect(entries.length).toBeGreaterThan(1000);
    expect(nl.login_submit).toBe('Inloggen');
    expect(nl.profile_title).toBe('Gebruikersprofiel');
  });

  it('keep every placeholder and line break of the English text', () => {
    const broken = entries.filter(
      ([key, text]) =>
        JSON.stringify(markers(text)) !== JSON.stringify(markers(en[key])) ||
        lineBreaks(text) !== lineBreaks(en[key]),
    );
    expect(broken.map(([key]) => key)).toEqual([]);
  });

  it('has no empty texts', () => {
    expect(entries.filter(([, text]) => !text.trim()).map(([key]) => key)).toEqual([]);
  });
});
