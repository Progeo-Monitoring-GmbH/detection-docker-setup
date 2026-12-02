import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import { Plus, X } from 'react-bootstrap-icons';
import PillButton from '../ui/kit/PillButton';
import { paramOptionsFor, SET_PARAMS } from './deviceParams';
import { CONFIRM_COMMANDS, HOURS, optionLabel, type ParamRow, paramRow, SIMPLE_COMMANDS } from './deviceCommands';
import { childTestId, repeatedTestId } from '../../testIds';

/** The forms of DeviceCommandsDialog that queue commands. */

/** A spinner on the button of the command being queued. */
const busyIcon = (busy: string | null, command: string) =>
  busy === command ? <Spinner animation="border" size="sm" /> : undefined;

/** The one-click commands (restart asked first) and the switch of the file editor. */
export const SendActions = ({
  testId,
  busy,
  allowed,
  canUpdate,
  updateOpen,
  onToggleUpdate,
  onRestart,
  onQueue,
}: {
  testId: string;
  busy: string | null;
  allowed: (command: string) => boolean;
  canUpdate: boolean;
  updateOpen: boolean;
  onToggleUpdate: () => void;
  onRestart: () => void;
  onQueue: (command: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div>
      <div className="device-commands-section-title">
        {t('device_commands_send')}
      </div>
      <div
        className="device-commands-actions"
        data-testid={childTestId(testId, 'actions')}
      >
        {SIMPLE_COMMANDS.filter(allowed).map((command) => (
          <PillButton
            key={command}
            variant="accent"
            icon={busyIcon(busy, command)}
            label={t(`device_command_${command}`)}
            title={t(`device_command_${command}_hint`)}
            disabled={busy !== null}
            onClick={() =>
              CONFIRM_COMMANDS.has(command) ? onRestart() : onQueue(command)
            }
            testId={childTestId(testId, 'command')}
            testKey={command}
          />
        ))}
        {canUpdate && (
          <PillButton
            variant="accent"
            active={updateOpen}
            label={t('device_commands_update_open')}
            title={t('device_commands_update_open_hint')}
            onClick={onToggleUpdate}
            testId={childTestId(testId, 'update-open')}
          />
        )}
      </div>
    </div>
  );
};

/** "logs": one hour of the controller's log, or the whole day (a command per hour). */
export const LogsSection = ({
  testId,
  busy,
  onQueue,
}: {
  testId: string;
  busy: string | null;
  onQueue: (payload?: unknown, payloads?: unknown[]) => void;
}) => {
  const { t } = useTranslation();
  const [logHour, setLogHour] = useState(() => new Date().getHours());
  return (
    <div>
      <div className="device-commands-section-title">
        {t('device_command_logs')}
      </div>
      <div className="device-commands-row">
        <select
          aria-label={t('device_commands_logs_hour_label')}
          value={logHour}
          onChange={(event) => setLogHour(Number(event.target.value))}
          className="device-commands-input"
          data-testid={childTestId(testId, 'logs-hour')}
        >
          {HOURS.map((hour) => (
            <option key={hour} value={hour}>
              {t('device_commands_logs_hour', {
                hour: String(hour).padStart(2, '0'),
              })}
            </option>
          ))}
        </select>
        <PillButton
          variant="accent"
          label={t('device_commands_logs_get')}
          icon={busyIcon(busy, 'logs')}
          disabled={busy !== null}
          onClick={() => onQueue({ hour: logHour })}
          testId={childTestId(testId, 'logs-get')}
        />
        <PillButton
          variant="accent"
          label={t('device_commands_logs_day')}
          disabled={busy !== null}
          onClick={() => onQueue(undefined, HOURS.map((hour) => ({ hour })))}
          testId={childTestId(testId, 'logs-day')}
        />
        <span className="device-commands-hint">
          {t('device_commands_logs_hint')}
        </span>
      </div>
    </div>
  );
};

type ParamRowEditorProps = {
  testId: string;
  row: ParamRow;
  keys: typeof SET_PARAMS;
  isM5: boolean;
  removable: boolean;
  onChange: (row: ParamRow) => void;
  onRemove: () => void;
};

/** The parameter of a set_params row. */
const ParamKeySelect = ({
  testId,
  row,
  keys,
  onChange,
}: Pick<ParamRowEditorProps, 'testId' | 'row' | 'keys' | 'onChange'>) => {
  const { t } = useTranslation();
  return (
    <select
      aria-label={t('device_commands_param_key')}
      value={row.key}
      onChange={(event) =>
        // Another parameter - its own first valid value.
        onChange(paramRow(event.target.value))
      }
      className="device-commands-input device-commands-input--grow"
      data-testid={childTestId(testId, 'param-key')}
      data-test-key={row.key}
    >
      {keys.map((spec) => (
        <option key={spec.key} value={spec.key}>
          {t(spec.labelKey)} ({spec.key})
        </option>
      ))}
    </select>
  );
};

/** One set_params row: the parameter (its own and the unused ones), its value and remove. */
const ParamRowEditor = ({
  testId,
  row,
  keys,
  isM5,
  removable,
  onChange,
  onRemove,
}: ParamRowEditorProps) => {
  const { t } = useTranslation();
  return (
    <div
      className="device-commands-param"
      {...repeatedTestId(`${testId}-param`, row.key)}
    >
      <ParamKeySelect testId={testId} row={row} keys={keys} onChange={onChange} />
      <select
        aria-label={t('device_commands_param_value')}
        value={row.value}
        onChange={(event) => onChange({ ...row, value: Number(event.target.value) })}
        className="device-commands-input device-commands-input--grow"
        data-testid={childTestId(testId, 'param-value')}
        data-test-key={row.key}
      >
        {paramOptionsFor(row.key, isM5).map((option) => (
          <option key={option.value} value={option.value}>
            {optionLabel(t, option)}
          </option>
        ))}
      </select>
      <button
        type="button"
        title={t('device_commands_param_remove')}
        aria-label={t('device_commands_param_remove')}
        disabled={!removable}
        onClick={onRemove}
        className="device-commands-param-remove"
        data-testid={childTestId(testId, 'param-remove')}
        data-test-key={row.key}
      >
        <X size={16} />
      </button>
    </div>
  );
};

// Each parameter once: a row offers its own key and the unused ones.
const unusedParamKeys = (params: ParamRow[], except?: string) =>
  SET_PARAMS.filter(
    (spec) =>
      spec.key === except || !params.some((row) => row.key === spec.key),
  );

type ParamsSectionProps = {
  testId: string;
  params: ParamRow[];
  setParams: (params: ParamRow[]) => void;
  isM5: boolean;
  busy: string | null;
  onSend: () => void;
};

/** Add a parameter (the first unused one) and send them all. */
const ParamsActions = ({
  testId,
  params,
  setParams,
  busy,
  onSend,
}: Omit<ParamsSectionProps, 'isM5'>) => {
  const { t } = useTranslation();
  const unused = unusedParamKeys(params);
  return (
    <div className="device-commands-inline">
      <PillButton
        variant="ghost"
        icon={<Plus size={14} />}
        label={t('device_commands_param_add')}
        disabled={unused.length === 0}
        testId={childTestId(testId, 'param-add')}
        onClick={() => {
          const [next] = unused;
          if (next) {
            setParams([...params, paramRow(next.key)]);
          }
        }}
      />
      <PillButton
        variant="accent"
        label={t('device_commands_send_params')}
        icon={busyIcon(busy, 'set_params')}
        disabled={busy !== null || params.length === 0}
        onClick={onSend}
        testId={childTestId(testId, 'send-params')}
      />
    </div>
  );
};

/** "set_params": parameters and values of the firmware's list, each parameter once. */
export const ParamsSection = (props: ParamsSectionProps) => {
  const { testId, params, setParams, isM5 } = props;
  const { t } = useTranslation();
  return (
    <div>
      <div className="device-commands-section-title">
        {t('device_command_set_params')}
      </div>
      <div className="device-commands-stack">
        {params.map((row, index) => (
          <ParamRowEditor
            key={row.key}
            testId={testId}
            row={row}
            keys={unusedParamKeys(params, row.key)}
            isM5={isM5}
            removable={params.length !== 1}
            onChange={(next) => setParams(params.map((p, i) => (i === index ? next : p)))}
            onRemove={() => setParams(params.filter((_, i) => i !== index))}
          />
        ))}
        <ParamsActions {...props} />
        <span className="device-commands-hint">
          {t('device_commands_params_hint')}
        </span>
      </div>
    </div>
  );
};

type UpdateSectionProps = {
  testId: string;
  path: string;
  content: string;
  onPath: (path: string) => void;
  onContent: (content: string) => void;
  busy: string | null;
  onSend: () => void;
  onClose: () => void;
};

/** "update": a whole file (by default the config) for the controller - superusers only. */
export const UpdateSection = ({
  testId,
  path,
  content,
  onPath,
  onContent,
  busy,
  onSend,
  onClose,
}: UpdateSectionProps) => {
  const { t } = useTranslation();
  return (
    <div data-testid={childTestId(testId, 'update')}>
      <div className="device-commands-section-title">
        {t('device_command_update')}
      </div>
      <div className="device-commands-stack">
        <input
          aria-label={t('device_commands_update_path')}
          value={path}
          onChange={(event) => onPath(event.target.value)}
          className="device-commands-input font-monospace"
          data-testid={childTestId(testId, 'update-path')}
        />
        <textarea
          aria-label={t('device_commands_update_content')}
          placeholder={t('device_commands_update_content')}
          value={content}
          onChange={(event) => onContent(event.target.value)}
          rows={8}
          spellCheck={false}
          autoComplete="off"
          className="device-commands-input device-commands-input--text font-monospace"
          data-testid={childTestId(testId, 'update-content')}
        />
        <div className="device-commands-inline">
          <PillButton
            variant="accent"
            label={t('device_commands_send_update')}
            icon={busyIcon(busy, 'update')}
            disabled={busy !== null || !content.trim()}
            onClick={onSend}
            testId={childTestId(testId, 'send-update')}
          />
          <PillButton
            variant="ghost"
            label={t('device_commands_update_close')}
            onClick={onClose}
            testId={childTestId(testId, 'update-close')}
          />
        </div>
        <span className="device-commands-hint">
          {t('device_commands_update_hint')}
        </span>
      </div>
    </div>
  );
};
