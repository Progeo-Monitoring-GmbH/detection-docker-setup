// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mutation } from './useMutation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Pending = {
  url: string;
  body: unknown;
  ok: (response: unknown) => void;
  fail: (error: unknown) => void;
};

// Requests stay open until a test answers them; the snackbars are collected.
const api = vi.hoisted(() => ({
  pending: [] as Pending[],
  snackbars: [] as { text: string; variant: string }[],
  auth: { user: 'anna' },
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_post: (auth: unknown, url: string, body: unknown, ok: Pending['ok'], fail: Pending['fail']) => {
      expect(auth).toBe(api.auth);
      api.pending.push({ url, body, ok, fail });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({
    enqueueSnackbar: (text: string, options: { variant: string }) =>
      api.snackbars.push({ text, variant: options.variant }),
  }),
}));

const { useMutation } = await import('./useMutation');

let root: Root;
let mutation: Mutation;

const Probe = () => {
  const result = useMutation();
  // Handed out after every render (act() flushes it before the checks).
  useLayoutEffect(() => {
    mutation = result;
  });
  return null;
};

beforeEach(() => {
  api.pending.length = 0;
  api.snackbars.length = 0;
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
});

afterEach(() => {
  act(() => root.unmount());
});

describe('useMutation', () => {
  it('posts the body and is busy until the answer', async () => {
    const onSuccess = vi.fn();
    let result: Promise<unknown> = Promise.resolve();
    act(() => {
      result = mutation.run('/v1/thing/', { name: 'Halle 7' }, { success: 'Saved.', onSuccess });
    });
    expect(api.pending).toMatchObject([{ url: '/v1/thing/', body: { name: 'Halle 7' } }]);
    expect(mutation.busy).toBe(true);

    const response = { data: { id: 3 } };
    act(() => api.pending[0].ok(response));

    expect(mutation.busy).toBe(false);
    expect(onSuccess).toHaveBeenCalledWith(response);
    expect(api.snackbars).toEqual([{ text: 'Saved.', variant: 'success' }]);
    await expect(result).resolves.toBe(response);
  });

  it('shows "<failure>: <reason>" and resolves with nothing after a failure', async () => {
    const onError = vi.fn();
    let result: Promise<unknown> = Promise.resolve();
    act(() => {
      result = mutation.run('/v1/thing/', {}, { success: 'Saved.', failure: 'Could not save', onError });
    });

    const error = { response: { status: 400, data: { reason: 'name is missing' } } };
    act(() => api.pending[0].fail(error));

    expect(mutation.busy).toBe(false);
    expect(onError).toHaveBeenCalledWith(error);
    expect(api.snackbars).toEqual([{ text: 'Could not save: name is missing', variant: 'error' }]);
    await expect(result).resolves.toBeUndefined();
  });

  it('stays silent without messages - the callbacks show the outcome', () => {
    act(() => void mutation.run('/v1/a/'));
    act(() => void mutation.run('/v1/b/'));
    expect(api.pending.map((request) => request.body)).toEqual([{}, {}]);

    act(() => api.pending[0].ok({ data: {} }));
    // The second request is still on its way.
    expect(mutation.busy).toBe(true);

    act(() => api.pending[1].fail({ message: 'offline' }));
    expect(mutation.busy).toBe(false);
    expect(api.snackbars).toEqual([]);
  });

  it('keeps run() the same function between renders', () => {
    const first = mutation.run;
    act(() => root.render(<Probe />));
    expect(mutation.run).toBe(first);
  });
});
