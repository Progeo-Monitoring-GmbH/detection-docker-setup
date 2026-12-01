// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The commands of one controller: queue, confirm, cancel, show a result. */

const api = vi.hoisted(() => ({
  posts: [] as { url: string; data: Record<string, unknown> }[],
  result: null as unknown,
  commands: [] as Record<string, unknown>[],
}));
vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      if (url.includes('/result/')) {
        ok({ data: { result: api.result } });
      } else {
        ok({
          data: {
            commands: api.commands,
            available: ['identify', 'measure', 'get_config', 'restart', 'logs', 'set_params', 'update'].map((command) => ({
              command,
              superuser_only: command === 'update',
              allowed: true,
            })),
            pending_ttl_hours: 24,
            result_ttl_days: 7,
            last_command_poll: null,
          },
        });
      }
      return Promise.resolve();
    },
    perform_post: (_auth: unknown, url: string, data: Record<string, unknown>, ok: () => void) => {
      api.posts.push({ url, data });
      ok();
      return Promise.resolve();
    },
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({ user: { is_staff: false } }) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: () => undefined }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && 'device' in options ? `${key}:${String(options.device)}` : key,
  }),
}));
vi.mock('../ui/Snackbar.jsx', () => ({
  showErrorBar: () => undefined,
  showRequestError: () => undefined,
  showSuccessBar: () => undefined,
}));

const { default: DeviceCommandsDialog } = await import('./DeviceCommandsDialog');

let container: HTMLDivElement;
let root: Root;

const one = (id: string, key?: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`);
const click = (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  act(() => element!.click());
};
const typeInto = (id: string, value: string) => {
  const input = one(id) as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const render = (props: { canEdit?: boolean; isSuperuser?: boolean } = {}) =>
  act(() =>
    root.render(
      <DeviceCommandsDialog
        device={{ id: 5, location: 7, raw_hash: '1312-01', display_name: 'Halle Nord' }}
        isSuperuser={props.isSuperuser ?? true}
        canEdit={props.canEdit ?? true}
        onClose={() => undefined}
      />,
    ),
  );

beforeEach(() => {
  api.posts.length = 0;
  api.result = null;
  api.commands = [
    {
      id: 11,
      command: 'logs',
      status: 'pending',
      created: null,
      sent_at: null,
      finished_at: null,
      created_by: 'Erika Beispiel',
      summary: { hour: 3 },
      error: null,
      has_result: false,
    },
    {
      id: 10,
      command: 'get_config',
      status: 'success',
      created: null,
      sent_at: null,
      finished_at: null,
      created_by: null,
      summary: {},
      error: null,
      has_result: true,
    },
  ];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('DeviceCommandsDialog', () => {
  it('lists the commands with their summary, and the one-click commands', () => {
    render();
    expect(one('device-commands-history-row', '11')?.textContent).toContain('device_commands_logs_hour');
    expect(one('device-commands-status', '11')?.className).toContain('device-commands-status--pending');
    expect(one('device-commands-command', 'identify')).not.toBeNull();
    expect(one('device-commands-update-open')).not.toBeNull();
  });

  it('queues a simple command at once, restart only after its ConfirmDialog', () => {
    render();
    click(one('device-commands-command', 'identify'));
    expect(api.posts).toEqual([{ url: '/v1/device/5/commands/queue/?location=7', data: { command: 'identify' } }]);

    click(one('device-commands-command', 'restart'));
    expect(api.posts).toHaveLength(1);
    expect(one('device-commands-restart-dialog')?.textContent).toContain('device_commands_confirm_restart:Halle Nord');
    click(one('device-commands-restart-dialog-confirm'));
    expect(api.posts[1].data).toEqual({ command: 'restart' });
    expect(one('device-commands-restart-dialog')).toBeNull();
  });

  it('queues the logs of a whole day as one command per hour', () => {
    render();
    click(one('device-commands-logs-day'));
    expect((api.posts[0].data.payloads as unknown[]).length).toBe(24);
  });

  it('sends set_params after confirming', () => {
    render();
    click(one('device-commands-send-params'));
    click(one('device-commands-send-params-dialog-confirm'));
    expect(api.posts[0].data.command).toBe('set_params');
    expect(Object.keys(api.posts[0].data.payload as object)).toEqual(['pulldown_resistance']);
  });

  it('sends a file update to the default path and clears the editor', () => {
    render();
    click(one('device-commands-update-open'));
    typeInto('device-commands-update-content', 'return {}');
    click(one('device-commands-send-update'));
    click(one('device-commands-send-update-dialog-confirm'));
    expect(api.posts[0].data).toEqual({
      command: 'update',
      payload: { path: 'config/device_config.lua', content: 'return {}' },
    });
    expect(one('device-commands-update')).toBeNull();
  });

  it('cancels a pending command after asking', () => {
    render();
    click(one('device-commands-cancel', '11'));
    expect(one('device-commands-cancel-command-dialog-cancel')?.textContent).toBe('device_commands_keep_command');
    click(one('device-commands-cancel-command-dialog-confirm'));
    expect(api.posts[0].url).toBe('/v1/device/5/commands/11/cancel/?location=7');
  });

  it('shows a get_config result and moves it into the editor', () => {
    api.result = { path: 'config/other.lua', content: 'return { a = 1 }' };
    render();
    click(one('device-commands-show-result', '10'));
    expect(one('device-commands-result')?.textContent).toContain('return { a = 1 }');
    click(one('device-commands-result-edit'));
    expect(one('device-commands-result')).toBeNull();
    expect((one('device-commands-update-path') as HTMLInputElement).value).toBe('config/other.lua');
  });

  it('shows an identify result as a table', () => {
    api.result = { chip_id: 'abc', ip: null };
    render();
    click(one('device-commands-show-result', '10'));
    expect(one('device-commands-identity-row', 'ip')?.textContent).toContain('–');
  });

  it('offers nothing to send without edit rights', () => {
    render({ canEdit: false, isSuperuser: false });
    expect(one('device-commands-actions')).toBeNull();
    expect(one('device-commands-send-params')).toBeNull();
    expect(one('device-commands-cancel', '11')).toBeNull();
    expect(one('device-commands-show-result', '10')).toBeNull();
  });
});
