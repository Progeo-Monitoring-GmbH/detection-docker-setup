// @vitest-environment jsdom
// The Schnittstelle page (/interface/): every interface is a card written as
// a table (InterfaceConfigCard) that loads its config when it is unfolded.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  gets: [] as string[],
  posts: [] as { url: string; data: unknown }[],
  /** The permissions the user lacks. */
  missing: [] as string[],
  snackbars: [] as string[],
}));

const CONFIGS: Record<string, Record<string, unknown>> = {
  '/v1/interface/smtp/': {
    sender: 'Mess-Server <noreply@progeo.com>',
    server: 'smtp.progeo.com',
    port: 2525,
    username: 'mailer@progeo.com',
    password: '********',
  },
  '/v1/interface/modbus/': { host: '10.0.0.7' },
  '/v1/interface/sms/': { account_reference: 'EX0000001', username: 'sms@progeo.com', password: '********' },
  '/v1/interface/messenger/whatsapp/': { phone_number_id: '1055', access_token: '********' },
};

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      api.gets.push(url);
      ok({ data: url.endsWith('/webhook/') ? { webhook: { url: 'https://portal.progeo.com/hook' } } : { config: CONFIGS[url] ?? {} } });
    },
    perform_post: (_auth: unknown, url: string, data: unknown, ok: (response: unknown) => void) => {
      api.posts.push({ url, data });
      ok({ data: url.endsWith('/test/') ? { test: { ok: true, steps: ['Connected', 'Logged in'] } } : {} });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('../../hooks/usePermissions', () => ({
  default: () => ({ hasPermission: (code: string) => !api.missing.includes(code) }),
}));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: (message: string) => api.snackbars.push(message) }),
}));
// The servers panel has its own spec (and loads when the page opens).
vi.mock('./SmtpServersPanel', () => ({ default: () => <div data-testid="smtp-servers-stub" /> }));

const { default: LocationInterfaceTab } = await import('./LocationInterfaceTab');

let container: HTMLDivElement;
let root: Root;

const byId = <T extends HTMLElement = HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`);
const field = (testId: string) => byId<HTMLInputElement>(testId)!;
const render = () => act(async () => root.render(<LocationInterfaceTab />));
const unfold = (card: string) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(`[data-testid="fold-toggle"][data-test-key="${card}"]`)!.click();
  });
const click = (testId: string) =>
  act(async () => {
    byId(testId)!.click();
  });
const type = (testId: string, value: string) =>
  act(async () => {
    const input = field(testId);
    const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });

beforeEach(() => {
  api.gets = [];
  api.posts = [];
  api.missing = [];
  api.snackbars = [];
  // The Collapse ends its slide on a timer - run here, it would fire after jsdom is gone.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => vi.runOnlyPendingTimers());
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('LocationInterfaceTab', () => {
  it('shows every card folded and loads none of their configs', async () => {
    await render();

    const cards = ['interface-smtp', 'interface-modbus', 'interface-sms', 'interface-messenger-signal',
      'interface-messenger-whatsapp', 'interface-messenger-matrix'];
    for (const card of cards) {
      expect(byId(card), card).not.toBeNull();
    }
    expect(byId('smtp-servers-stub')).not.toBeNull();
    expect(api.gets).toEqual([]);
    expect(byId('interface-smtp-sender')).toBeNull();
  });

  it('loads a card when it is unfolded - once - and fills its fields', async () => {
    await render();
    await unfold('interface-smtp');

    expect(api.gets).toEqual(['/v1/interface/smtp/']);
    expect(field('interface-smtp-sender').value).toBe('Mess-Server <noreply@progeo.com>');
    expect(field('interface-smtp-port').value).toBe('2525');
    expect(field('interface-smtp-reply-to').value).toBe('');
    // The stored password comes masked: the mask as a hint, nothing typed.
    expect(field('interface-smtp-password').type).toBe('password');
    expect(field('interface-smtp-password').placeholder).toBe('********');

    await unfold('interface-smtp');
    await unfold('interface-smtp');
    expect(api.gets).toEqual(['/v1/interface/smtp/']);
  });

  it('saves the form and loads the stored config again', async () => {
    await render();
    await unfold('interface-smtp');
    await type('interface-smtp-reply-to', 'support@progeo.com');
    await click('interface-smtp-save');

    expect(api.posts).toEqual([{
      url: '/v1/interface/smtp/',
      data: { ...CONFIGS['/v1/interface/smtp/'], reply_to: 'support@progeo.com' },
    }]);
    expect(api.snackbars).toEqual(['SMTP config saved.']);
    expect(api.gets).toEqual(['/v1/interface/smtp/', '/v1/interface/smtp/']);
  });

  it('shows the number fields with their defaults and stores numbers (Modbus)', async () => {
    await render();
    await unfold('interface-modbus');

    expect(field('interface-modbus-port').value).toBe('502');
    expect(field('interface-modbus-unit-id').value).toBe('1');
    expect(field('interface-modbus-start-address').value).toBe('0');

    await type('interface-modbus-timeout', '8');
    await click('interface-modbus-test');

    expect(api.posts).toEqual([{ url: '/v1/interface/modbus/test/', data: { host: '10.0.0.7', timeout: 8 } }]);
    expect(byId('interface-modbus-test-result-state')!.textContent).toBe('Test successful');
    expect(byId('interface-modbus-test-result-steps')!.textContent).toBe('ConnectedLogged in');
  });

  it('sends a test SMS to the typed number with the unsaved form', async () => {
    await render();
    await unfold('interface-sms');

    expect(byId<HTMLButtonElement>('interface-sms-test-button')!.disabled).toBe(true);
    await type('interface-sms-from', 'Portal');
    await type('interface-sms-test-to', ' +49 151 0000001 ');
    await click('interface-sms-test-button');

    expect(api.posts).toEqual([{
      url: '/v1/interface/sms/test/',
      data: { to: '+49 151 0000001', ...CONFIGS['/v1/interface/sms/'], from: 'Portal' },
    }]);
    expect(byId('interface-sms-test-result')).not.toBeNull();

    // Another recipient: the result no longer belongs to it.
    await type('interface-sms-test-to', '+49 151 0000002');
    expect(byId('interface-sms-test-result')).toBeNull();
  });

  it('sends the WhatsApp test in the chosen language and shows the webhook panel', async () => {
    await render();
    await unfold('interface-messenger-whatsapp');

    expect(api.gets).toEqual(['/v1/interface/messenger/whatsapp/', '/v1/interface/messenger/whatsapp/webhook/']);
    expect(byId('interface-whatsapp-webhook-url')!.textContent).toBe('https://portal.progeo.com/hook');
    expect(field('interface-messenger-whatsapp-access-token').placeholder).toBe('********');

    await type('interface-messenger-whatsapp-test-to', '+49 151 0000003');
    await type('interface-messenger-whatsapp-test-language', 'nl');
    await click('interface-messenger-whatsapp-test-button');

    expect(api.posts[0]).toEqual({
      url: '/v1/interface/messenger/whatsapp/test/',
      data: { to: '+49 151 0000003', language: 'nl', ...CONFIGS['/v1/interface/messenger/whatsapp/'] },
    });
  });

  it('only shows a card without the edit permission', async () => {
    api.missing = ['module_interface_sms_edit'];
    await render();
    await unfold('interface-sms');

    expect(field('interface-sms-username').disabled).toBe(true);
    expect(byId('interface-sms-save')).toBeNull();
    expect(byId('interface-sms-test-send')).toBeNull();
    expect(byId('interface-sms-read-only')!.textContent).toContain('module_interface_sms_edit');
  });

  it('shows the cards of the granted interfaces only', async () => {
    api.missing = ['module_interface_smtp_enabled', 'module_interface_sms_enabled'];
    await render();

    expect(byId('interface-modbus')).not.toBeNull();
    expect(byId('interface-smtp')).toBeNull();
    expect(byId('smtp-servers-stub')).toBeNull();
    expect(byId('interface-messenger-matrix')).toBeNull();

    api.missing.push('module_interface_modbus_enabled');
    await render();
    expect(byId('interface-no-access')).not.toBeNull();
  });
});
