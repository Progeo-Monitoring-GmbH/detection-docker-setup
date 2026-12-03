// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  auth: { token: 'token', canViewAsUser: true } as Record<string, unknown>,
  consent: {} as unknown,
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok) => {
      const data = api.get(url);
      return data ? ok({ data }) : undefined;
    },
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
vi.mock('../../components/privacy/ConsentProvider', () => ({
  useConsent: () => ({ consent: api.consent }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));
// The rating of /staff/measure-events/ has its own tests: a stand-in with its two outcomes.
vi.mock('./RatePromptRating', () => ({
  default: ({
    id,
    onDone,
    onSkip,
  }: {
    id: number;
    onDone: () => void;
    onSkip: () => void;
  }) => (
    <div data-testid="stub-rating" data-id={id}>
      <button type="button" data-testid="stub-done" onClick={onDone} />
      <button type="button" data-testid="stub-next" onClick={onSkip} />
    </div>
  ),
}));

const { RatePromptModal } = await import('./RatePromptModal');
const { markRatePrompt, takeRatePrompt } = await import('./ratePrompt');

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let location = '';

const Where = () => {
  const here = useLocation();
  useEffect(() => {
    location = here.pathname;
  });
  return null;
};

const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/']}>
        <RatePromptModal />
        <Where />
      </MemoryRouter>,
    );
  });
  // the lazy rating, the modal's transition
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const byTestId = (id: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = async (id: string) => {
  await act(async () => {
    byTestId(id)!.click();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const row = (id: number) => ({
  id,
  project_id: 1,
  event_id: id,
  location_id: null,
  location_name: null,
  device_id: 1,
  device_label: 'smartex mx',
  onset_at: null,
  sensor_count: 2,
  predicted: 'leak',
  predicted_score: 0.5,
  magnitude: 1,
  complete: true,
  origin: 'detected',
  review_count: 0,
  mean_ratings: {},
  reviewed_by_me: false,
});

const serve = (ids: number[]) =>
  api.get.mockImplementation(() => ({ events: ids.map(row), evaluation: [] }));

beforeEach(() => {
  api.get.mockReset();
  api.auth = { token: 'token', canViewAsUser: true };
  api.consent = {};
  sessionStorage.clear();
  localStorage.clear();
  location = '';
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  // The modal's and backdrop's fades end on a timer (dom-helpers'
  // transitionEnd fallback: the CSS duration - 0 in jsdom - plus 5 ms). Left
  // pending after the last test, it fires once jsdom is gone ("document is
  // not defined", an unhandled error that fails the run on CI).
  await new Promise((resolve) => setTimeout(resolve, 30));
});

describe('RatePromptModal', () => {
  it('asks nothing without a login', async () => {
    serve([1, 2, 3]);
    await render();
    expect(api.get).not.toHaveBeenCalled();
    expect(byTestId('me-prompt')).toBeNull();
  });

  it('after a staff login: asks for the events the server picked, once', async () => {
    serve([11, 12, 13]);
    markRatePrompt();
    await render();
    expect(api.get).toHaveBeenCalledWith('/v1/measure-events/prompt/?count=3');
    expect(byTestId('me-prompt-ask')!.textContent).toContain(
      'me_prompt_count {"count":3}',
    );
    expect(byTestId('me-prompt-ask')!.textContent).toContain(
      'me_level_definite',
    );
    expect(takeRatePrompt()).toBe(false); // taken
  });

  it('"Later" closes it', async () => {
    serve([11]);
    markRatePrompt();
    await render();
    await click('me-prompt-later');
    expect(byTestId('me-prompt-ask')).toBeNull();
  });

  it('rates the events one after the other, then thanks', async () => {
    serve([11, 12, 13]);
    markRatePrompt();
    await render();
    await click('me-prompt-start');
    expect(byTestId('stub-rating')!.dataset.id).toBe('11');
    expect(document.body.textContent).toContain(
      'me_prompt_progress {"position":1,"count":3}',
    );
    // the keys of the rating work at once: the focus is in its scope
    expect(document.activeElement).toBe(byTestId('me-prompt-rating'));
    expect(byTestId('me-prompt-rating')!.classList).toContain('me-keys-scope');

    await click('stub-done'); // every sensor of 11 rated
    expect(byTestId('stub-rating')!.dataset.id).toBe('12');
    await click('stub-next'); // N / "next event": 12 skipped
    expect(byTestId('stub-rating')!.dataset.id).toBe('13');
    await click('me-prompt-skip');
    expect(byTestId('me-prompt-done')!.textContent).toContain(
      'me_prompt_count {"count":1}',
    );
    await click('me-prompt-close');
    expect(byTestId('me-prompt')).toBeNull();
  });

  it('"Stop" before any rating closes it', async () => {
    serve([11, 12]);
    markRatePrompt();
    await render();
    await click('me-prompt-start');
    await click('me-prompt-stop');
    expect(byTestId('me-prompt')).toBeNull();
  });

  it('"Rate more" opens the page of the measure events', async () => {
    serve([11]);
    markRatePrompt();
    await render();
    await click('me-prompt-start');
    await click('stub-done');
    await click('me-prompt-more');
    expect(location).toBe('/staff/measure-events/');
  });

  it('a customer login asks nothing', async () => {
    serve([11]);
    api.auth = { token: 'token', canViewAsUser: false };
    markRatePrompt();
    await render();
    expect(api.get).not.toHaveBeenCalled();
    expect(byTestId('me-prompt')).toBeNull();
  });

  it('waits for the cookie choice', async () => {
    serve([11]);
    api.consent = null;
    markRatePrompt();
    await render();
    expect(api.get).not.toHaveBeenCalled();
    expect(takeRatePrompt()).toBe(true); // still waiting
  });

  it('no events for the user: no modal', async () => {
    serve([]);
    markRatePrompt();
    await render();
    expect(api.get).toHaveBeenCalled();
    expect(byTestId('me-prompt')).toBeNull();
  });
});

/** Logs in once more: unmounts the app, marks the login, renders again. */
const loginAgain = async () => {
  await act(async () => root?.unmount());
  container?.remove();
  document.body.innerHTML = '';
  markRatePrompt();
  await render();
};

describe('RatePromptModal: at most once a day', () => {
  it('a second login the same day asks nothing', async () => {
    serve([11]);
    api.auth = { token: 'token', canViewAsUser: true, user: { user_id: 5 } };
    markRatePrompt();
    await render();
    expect(byTestId('me-prompt-ask')).not.toBeNull();
    api.get.mockClear();
    await loginAgain();
    expect(api.get).not.toHaveBeenCalled();
    expect(byTestId('me-prompt')).toBeNull();
  });

  it('asks again the next day', async () => {
    serve([11]);
    api.auth = { token: 'token', canViewAsUser: true, user: { user_id: 5 } };
    localStorage.setItem('progeo.measureEventsPromptDay', '5:2000-01-01');
    markRatePrompt();
    await render();
    expect(byTestId('me-prompt-ask')).not.toBeNull();
  });

  it('another staff member in the same browser is asked too', async () => {
    serve([11]);
    api.auth = { token: 'token', canViewAsUser: true, user: { user_id: 5 } };
    markRatePrompt();
    await render();
    api.auth = { token: 'token', canViewAsUser: true, user: { user_id: 6 } };
    await loginAgain();
    expect(byTestId('me-prompt-ask')).not.toBeNull();
  });

  it('a login without events to rate does not use up the day', async () => {
    serve([]);
    api.auth = { token: 'token', canViewAsUser: true, user: { user_id: 5 } };
    markRatePrompt();
    await render();
    expect(byTestId('me-prompt')).toBeNull();
    serve([11]);
    await loginAgain();
    expect(byTestId('me-prompt-ask')).not.toBeNull();
  });
});
