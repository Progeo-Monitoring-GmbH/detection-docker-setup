// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  postAnswer: null as null | { ok?: unknown; error?: unknown },
}));
const hooks = vi.hoisted(() => ({
  auth: { user: { is_superuser: true } } as { user: Record<string, boolean> },
  snack: vi.fn(),
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      api.get(url);
      if (url.startsWith('/v1/location/accounts/')) {
        ok({
          data: {
            accounts: [
              { id: 1, name: 'Bauhof Nord' },
              { id: 2, name: 'Bauhof Süd' },
              { id: 3, name: 'Stadtwerke West' },
            ],
          },
        });
      } else {
        ok({ data: { flags: { 7: { notifications_disabled: false, purgeable: null, account_id: 1 } } } });
      }
    },
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: (response: unknown) => void,
      fail: (error: unknown) => void,
    ) => {
      api.post(url, body);
      if (api.postAnswer?.error) {
        fail(api.postAnswer.error);
      } else {
        ok(api.postAnswer?.ok);
      }
    },
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => hooks.auth }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: hooks.snack }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { LocationAccountCell, useLocationAccounts, resetLocationAccounts, locationAccountName } = await import(
  './LocationAccount'
);
const { useLocationFlags, resetLocationFlags } = await import('./locationFlags');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLocationAccounts();
  resetLocationFlags();
  api.get.mockClear();
  api.post.mockClear();
  api.postAnswer = null;
  hooks.snack.mockClear();
  hooks.auth = { user: { is_superuser: true } };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** One table row: the account cell of location 7 ("Halle 7"), its account from the flags store. */
const Row = ({ onRowClick }: { onRowClick?: () => void }) => {
  const { flagsOf } = useLocationFlags([7]);
  const { names, canChange } = useLocationAccounts();
  return (
    <div onClick={onRowClick}>
      <LocationAccountCell
        location={{ id: 7, name: 'Halle 7', accountId: flagsOf(7)?.account_id, accountName: 'aus der Zeile' }}
        names={names}
        canChange={canChange}
        testKey={7}
      />
    </div>
  );
};

const render = async (onRowClick?: () => void) => {
  act(() => root.render(<Row onRowClick={onRowClick} />));
  // The flags store asks in the next tick (one request for every table of the page).
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const cellText = () => container.querySelector('[data-testid="location-account"]')?.textContent;
const editButton = () => container.querySelector<HTMLButtonElement>('[data-testid="location-account-edit"]');
const dialog = () => document.body.querySelector('[data-testid="location-account-dialog"]');

const pick = (accountId: number) => {
  const select = document.body.querySelector<HTMLSelectElement>('[data-testid="location-account-select"]')!;
  act(() => {
    select.value = String(accountId);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

const confirm = () => document.body.querySelector<HTMLButtonElement>('[data-testid="location-account-dialog-confirm"]')!;

describe('locationAccountName', () => {
  it('prefers the account list, then the name the row came with', () => {
    const names = new Map([[2, 'Bauhof Süd']]);
    expect(locationAccountName(names, { id: 1, accountId: 2, accountName: 'alt' })).toBe('Bauhof Süd');
    expect(locationAccountName(names, { id: 1, accountId: 5, accountName: 'alt' })).toBe('alt');
    expect(locationAccountName(names, { id: 1 })).toBe('');
  });
});

describe('LocationAccountCell', () => {
  it('shows the account and, for superusers, the change button', async () => {
    await render();

    expect(cellText()).toBe('Bauhof Nord');
    expect(editButton()).not.toBeNull();
  });

  it('has no change button for staff - and loads no account list', async () => {
    hooks.auth = { user: { is_staff: true } };
    await render();

    expect(cellText()).toBe('aus der Zeile');
    expect(editButton()).toBeNull();
    expect(api.get.mock.calls.map(([url]) => url)).not.toContain('/v1/location/accounts/');
  });

  it('moves the location and every cell follows', async () => {
    const onRowClick = vi.fn();
    await render(onRowClick);
    act(() => editButton()!.click());
    expect(dialog()?.textContent).toContain('Halle 7');
    // The current account: nothing to save yet.
    expect(confirm().disabled).toBe(true);

    pick(2);
    api.postAnswer = { ok: { data: { location: { id: 7, account_id: 2, account_name: 'Bauhof Süd' }, moved: [7] } } };
    act(() => confirm().click());

    expect(api.post).toHaveBeenCalledWith('/v1/location/7/account/', { account_id: 2 });
    expect(dialog()).toBeNull();
    expect(cellText()).toBe('Bauhof Süd');
    expect(hooks.snack).toHaveBeenCalledTimes(1);
    // Clicks in the cell and its dialog never open the row.
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the reason when the move is refused', async () => {
    await render();
    act(() => editButton()!.click());
    pick(3);
    api.postAnswer = { error: { response: { data: { success: false, code: 'other_database' } } } };
    act(() => confirm().click());

    expect(document.body.querySelector('[data-testid="location-account-error"]')?.textContent).toBe(
      'location_account_other_database',
    );
    expect(cellText()).toBe('Bauhof Nord');
  });

  it('filters the accounts by the search', async () => {
    await render();
    act(() => editButton()!.click());
    const search = document.body.querySelector<HTMLInputElement>('[data-testid="location-account-search"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(search, 'stadt');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const options = [...document.body.querySelectorAll('[data-testid="location-account-select"] option')].map(
      (option) => option.textContent,
    );
    // The current account stays listed (selected), the others narrowed down.
    expect(options).toEqual(['Bauhof Nord', 'Stadtwerke West']);
  });
});
