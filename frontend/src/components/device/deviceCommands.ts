import type { TFunction } from 'i18next';
import { formatDate } from '../../main/dateFormat';
import { type ParamOption, SET_PARAMS } from './deviceParams';

/** Types, constants and texts of the controller commands (DeviceCommandsDialog). */

/** A row of /v1/device/<id>/commands/ - payload and result are never listed. */
export type DeviceCommand = {
  id: number;
  command: string;
  status:
    | 'pending'
    | 'sent'
    | 'success'
    | 'failed'
    | 'timeout'
    | 'expired'
    | 'cancelled';
  created: string | null;
  sent_at: string | null;
  finished_at: string | null;
  created_by: string | null;
  summary: {
    params?: Record<string, unknown>;
    path?: string;
    bytes?: number;
    sha256?: string;
    hour?: number;
    /** A step of a firmware update ("upgrade", or the "get_config" before it). */
    upgrade?: { from: string; to: string; target: string };
    /** set_thresholds: "project" and {input: threshold, -1 = off} - or, too large to send, the count. */
    thresholds?: Record<string, number>;
  };
  error: string | null;
  has_result: boolean;
};

type CommandChoice = {
  command: string;
  superuser_only: boolean;
  allowed: boolean;
};

export type CommandsResponse = {
  commands: DeviceCommand[];
  available: CommandChoice[];
  pending_ttl_hours: number;
  result_ttl_days: number;
  last_command_poll: string | null;
};

export type CommandDevice = {
  id: number;
  location: number | null;
  raw_hash: string;
  display_name?: string;
};

/** What waits for its ConfirmDialog: everything that changes the controller, or drops a queued command. */
export type Ask =
  | { kind: 'restart' | 'send-update' | 'send-params' }
  | { kind: 'cancel-command'; command: DeviceCommand };

/** A set_params row: one of SET_PARAMS and one of its option values. */
export type ParamRow = { key: string; value: number };

/** A command result on screen (superusers). */
export type CommandResult = { id: number; command: string; value: unknown };

const paramSpec = (key: string) =>
  SET_PARAMS.find((spec) => spec.key === key) ?? SET_PARAMS[0];
export const paramRow = (key: string): ParamRow => ({
  key,
  value: paramSpec(key).options[0].value,
});

// One click queues these; set_params and update have their own forms.
export const SIMPLE_COMMANDS = ['identify', 'measure', 'get_config', 'restart'];
// set_thresholds in the history: this many inputs by name, the rest counted.
const THRESHOLDS_SHOWN = 6;
// logs: one command per hour of the day (the controller sends that hour's log).
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
// One-click commands asked first (a ConfirmDialog) - they interrupt the controller's work.
export const CONFIRM_COMMANDS = new Set(['restart']);
export const OPEN_STATUSES = new Set(['pending', 'sent']);
export const DEFAULT_CONFIG_PATH = 'config/device_config.lua';

/** The path an update is sent to: the typed one, or the controller's config. */
export const updatePathOrDefault = (path: string) => path.trim() || DEFAULT_CONFIG_PATH;

/** A result that is a flat object of plain values (identify: chip id, IP, ...). */
export const flatEntries = (value: unknown): [string, string][] | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (
    !entries.length ||
    entries.some(([, item]) => item !== null && typeof item === 'object')
  ) {
    return null;
  }
  return entries.map(([key, item]) => [
    key,
    item === null ? '–' : String(item),
  ]);
};

/** A text result ({content, path}: a config or a log), else null. */
export const configContent = (value: unknown) =>
  value &&
  typeof value === 'object' &&
  typeof (value as { content?: unknown }).content === 'string'
    ? (value as { content: string; path?: string })
    : null;

export const time = (value: string | null) =>
  value ? formatDate(value, 'dateTimeSeconds') : '–';

/** The body of a queue request: `payloads` queue the command once per entry. */
export const queueBody = (command: string, payload?: unknown, payloads?: unknown[]) => {
  if (payloads) {
    return { command, payloads };
  }
  return payload === undefined ? { command } : { command, payload };
};

/** Whether `command` is offered to this user for the device (canEdit aside). */
export const commandAllowed = (data: CommandsResponse | null, command: string) =>
  (data?.available ?? []).some((choice) => choice.command === command && choice.allowed);

export const optionLabel = (t: TFunction, option: ParamOption) =>
  option.labelKey ? t(option.labelKey) : `${option.label} (${option.value})`;

/** "Pulldown: 100k, Interval: 5min (300)" - the set_params rows as the ConfirmDialog names them. */
const paramsText = (t: TFunction, params: ParamRow[]) =>
  params
    .map(({ key, value }) => {
      const option = paramSpec(key).options.find((item) => item.value === value);
      return `${t(paramSpec(key).labelKey)}: ${option ? optionLabel(t, option) : value}`;
    })
    .join(', ');

/** "Location 100 · Input 5: 120 · Input 99: off" - the first THRESHOLDS_SHOWN inputs, then "+n". */
const thresholdsText = (t: TFunction, thresholds: Record<string, number>) => {
  const { project, sensors, ...inputs } = thresholds;
  const parts = [t('device_thresholds_location', { value: project })];
  if (typeof sensors === 'number') {
    parts.push(t('device_thresholds_inputs', { count: sensors }));
  }
  const entries = Object.entries(inputs);
  entries.slice(0, THRESHOLDS_SHOWN).forEach(([input, value]) => {
    parts.push(
      t('device_thresholds_input', {
        input,
        value: value === -1 ? t('device_thresholds_off') : value,
      }),
    );
  });
  if (entries.length > THRESHOLDS_SHOWN) {
    parts.push(`+${entries.length - THRESHOLDS_SHOWN}`);
  }
  return parts.join(' · ');
};

/** The redacted summary of a command as one line of the history. */
export const summaryText = (t: TFunction, { summary }: DeviceCommand) => {
  if (summary.upgrade) {
    return t('device_firmware_step', {
      from: summary.upgrade.from,
      to: summary.upgrade.to,
    });
  }
  if (summary.thresholds) {
    return thresholdsText(t, summary.thresholds);
  }
  if (summary.params) {
    return Object.entries(summary.params)
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(', ');
  }
  if (typeof summary.hour === 'number') {
    return t('device_commands_logs_hour', {
      hour: String(summary.hour).padStart(2, '0'),
    });
  }
  if (summary.path) {
    return `${summary.path} · ${summary.bytes ?? 0} B`;
  }
  return '';
};

/** When a command finished - or was sent, while it runs. */
export const finishedText = (t: TFunction, command: DeviceCommand) => {
  if (command.finished_at) {
    return time(command.finished_at);
  }
  return command.sent_at ? t('device_commands_sent_at', { time: time(command.sent_at) }) : '–';
};

/** What the ConfirmDialog texts of an Ask are about. */
type AskSubject = {
  deviceName: string;
  updatePath: string;
  updateContent: string;
  params: ParamRow[];
};

/** The ConfirmDialog's title, text and confirm label for `pending` (always with the device and the consequence). */
export const askTexts = (t: TFunction, pending: Ask, { deviceName, updatePath, updateContent, params }: AskSubject) => {
  switch (pending.kind) {
    case 'restart':
      return {
        title: t(`device_commands_confirm_${pending.kind}_title`),
        message: t(`device_commands_confirm_${pending.kind}`, {
          device: deviceName,
        }),
        confirm: t(`device_command_${pending.kind}`),
      };
    case 'send-update':
      return {
        title: t('device_commands_confirm_update_title'),
        message: t('device_commands_confirm_update', {
          device: deviceName,
          path: updatePathOrDefault(updatePath),
          bytes: new TextEncoder().encode(updateContent).length,
        }),
        confirm: t('device_commands_send_update'),
      };
    case 'send-params':
      return {
        title: t('device_commands_confirm_params_title'),
        message: t('device_commands_confirm_params', {
          device: deviceName,
          params: paramsText(t, params),
        }),
        confirm: t('device_commands_send_params'),
      };
    default:
      return {
        title: t('device_commands_confirm_cancel_title'),
        message: t('device_commands_confirm_cancel', {
          device: deviceName,
          command: t(`device_command_${pending.command.command}`),
          id: pending.command.id,
        }),
        confirm: t('device_commands_cancel_command'),
      };
  }
};
