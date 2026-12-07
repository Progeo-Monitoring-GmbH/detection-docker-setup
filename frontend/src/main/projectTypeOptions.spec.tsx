// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = (response: { data: unknown }) => void;

/** The requests on their way and the login the hooks see. */
const api = vi.hoisted(() => ({
  pending: [] as { url: string; answer: Answer; fail: () => void }[],
  auth: { token: '' },
}));
vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, answer: Answer, fail: () => void) => {
      api.pending.push({ url, answer, fail });
      return Promise.resolve();
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
// A token that is no JWT stands for itself - one "user" per token.
vi.mock('../tokenRefresh', () => ({ tokenUserKey: (token: string) => (token ? `user:${token}` : '') }));

const { useProjectTypeOptions } = await import('./projectTypeOptions');

const shown: Record<string, string> = {};
const note = (name: string, labels: string) => {
  shown[name] = labels;
};

const Probe = ({ name }: { name: string }) => {
  const options = useProjectTypeOptions();
  note(name, options.map((option) => option.label).join(','));
  return null;
};

const PRODUCTS = [
  { value: 1, label: 'smartex dm' },
  { value: 10, label: 'smartex io' },
];

let root: Root;

const render = (...names: string[]) =>
  act(() => root.render(<>{names.map((name) => <Probe key={name} name={name} />)}</>));

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  api.pending = [];
});

afterEach(() => {
  act(() => root.unmount());
});

describe('useProjectTypeOptions', () => {
  it('asks once per login, for every page that offers the products', () => {
    api.auth = { token: 'anna' };
    render('objekt', 'einstellungen');
    expect(api.pending.map((request) => request.url)).toEqual(['/v1/location/project-types/']);

    act(() => api.pending.shift()?.answer({ data: { project_types: PRODUCTS } }));
    expect(shown).toMatchObject({ objekt: 'smartex dm,smartex io', einstellungen: 'smartex dm,smartex io' });

    // A page opened later has them at once.
    render('objekt', 'einstellungen', 'anlegen');
    expect(shown.anlegen).toBe('smartex dm,smartex io');
    expect(api.pending).toEqual([]);
  });

  it('asks again for another login', () => {
    api.auth = { token: 'berta' };
    render('objekt');

    expect(shown.objekt).toBe('');
    expect(api.pending).toHaveLength(1);
  });

  it('asks again on the next page after a failed request', () => {
    api.auth = { token: 'carla' };
    render('objekt');
    act(() => api.pending.shift()?.fail());
    expect(shown.objekt).toBe('');

    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    render('anlegen');

    expect(api.pending).toHaveLength(1);
  });
});
