// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Escalation } from './escalations';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../axiosConfig', () => ({
  default: {
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: (response: unknown) => void,
    ) => {
      api.post(url, body);
      ok({ data: { escalation: { id: 3 } } });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('../components/ui/kit/BoldTrans', () => ({
  default: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

const { default: EscalationDetail } = await import('./EscalationDetail');

const escalation = (overrides: Partial<Escalation> = {}): Escalation => ({
  id: 3,
  location: 12,
  location_name: 'Lagerhalle Birkenweg',
  project_id: 4721,
  title: 'Analyse-Anfrage: 4721 Lagerhalle Birkenweg',
  status: 'open',
  assigned_to: null,
  assigned_to_name: null,
  created_by: 50,
  created_by_name: 'Jorien Vandermolen',
  created: '2026-12-07T09:00:00Z',
  updated: '2026-12-07T09:00:00Z',
  closed_at: null,
  closed_by: null,
  closed_by_name: null,
  entry_count: 3,
  view_state: null,
  customer: true,
  entries: [
    {
      id: 1, kind: 'created', author: 50, author_name: 'Jorien Vandermolen',
      text: 'Wasser im Treppenhaus', data: { help_request: true, from_customer: true },
      created: '2026-12-07T09:00:00Z',
    },
    {
      id: 2, kind: 'comment', author: 7, author_name: 'Tamme Okkerse',
      text: 'Intern: Techniker fragen', data: {}, created: '2026-12-07T10:00:00Z',
    },
    {
      id: 3, kind: 'comment', author: 7, author_name: 'Tamme Okkerse',
      text: 'Wir schauen uns das an', data: { to_customer: true }, created: '2026-12-07T11:00:00Z',
    },
  ],
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  api.post.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const renderDetail = (shown: Escalation) =>
  act(() => {
    root.render(
      <MemoryRouter>
        <EscalationDetail escalation={shown} staff={[]} onChanged={() => {}} />
      </MemoryRouter>,
    );
  });

const byTestId = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const type = async (element: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('EscalationDetail - a customer escalation', () => {
  it('marks what the customer wrote and what went to them, internal comments not', () => {
    renderDetail(escalation());

    expect(container.querySelectorAll('[data-testid="escalation-entry-from-customer"]')).toHaveLength(1);
    const sent = container.querySelectorAll('[data-testid="escalation-entry-to-customer"]');
    expect(sent).toHaveLength(1);
    expect(sent[0].getAttribute('data-test-key')).toBe('3');
    expect(sent[0].textContent).toBe('escalation_badge_to_customer');
  });

  it('sends a comment to the customer only with "An Kunden senden" ticked', async () => {
    renderDetail(escalation());
    const message = byTestId('escalation-message') as HTMLTextAreaElement;

    await type(message, 'Intern');
    await act(async () => byTestId('escalation-comment')?.click());
    expect(api.post).toHaveBeenLastCalledWith('/v1/escalation/3/comment/', { text: 'Intern' });

    await type(message, 'Bitte Foto schicken');
    await act(async () => byTestId('escalation-to-customer')?.click());
    await act(async () => byTestId('escalation-comment')?.click());
    expect(api.post).toHaveBeenLastCalledWith('/v1/escalation/3/comment/', {
      text: 'Bitte Foto schicken',
      to_customer: true,
    });
  });

  it('closes only with a closing text for the customer', async () => {
    renderDetail(escalation());
    await act(async () => byTestId('escalation-close')?.click());

    const confirm = byTestId('escalation-close-dialog-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await type(byTestId('escalation-close-text') as HTMLTextAreaElement, 'Ablauf gereinigt');
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    expect(api.post).toHaveBeenLastCalledWith('/v1/escalation/3/close/', { text: 'Ablauf gereinigt' });
  });
});

describe('EscalationDetail - a staff escalation', () => {
  it('has no "An Kunden senden" and closes without a text, as before', async () => {
    renderDetail(escalation({ customer: false, created_by: 7, entries: [] }));

    expect(byTestId('escalation-to-customer')).toBeNull();
    await act(async () => byTestId('escalation-close')?.click());
    expect(byTestId('escalation-close-text')).toBeNull();
    const confirm = byTestId('escalation-close-dialog-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    expect(api.post).toHaveBeenLastCalledWith('/v1/escalation/3/close/', { text: '' });
  });
});
