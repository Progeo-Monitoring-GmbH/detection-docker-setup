import { useTranslation } from 'react-i18next';
import { X } from 'react-bootstrap-icons';
import PillButton from '../ui/kit/PillButton';
import {
  type CommandResult,
  type CommandsResponse,
  configContent,
  type DeviceCommand,
  finishedText,
  flatEntries,
  summaryText,
  time,
} from './deviceCommands';
import { childTestId, repeatedTestId } from '../../testIds';

/** What DeviceCommandsDialog shows: its header, a command's result and the history. */

/** Title, the controller's last command poll and how long commands wait - and close. */
export const CommandsHeader = ({
  testId,
  deviceName,
  data,
  onClose,
}: {
  testId: string;
  deviceName: string;
  data: CommandsResponse | null;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="device-commands-header">
      <div>
        <div className="device-commands-title">
          {t('device_commands_title')} · {deviceName}
        </div>
        <div
          className="device-commands-subtitle"
          data-testid={childTestId(testId, 'last-poll')}
        >
          {data?.last_command_poll
            ? t('device_commands_last_poll', {
                time: time(data.last_command_poll),
              })
            : t('device_commands_never_polled')}
          {data
            ? ` · ${t('device_commands_ttl', { hours: data.pending_ttl_hours })}`
            : ''}
        </div>
      </div>
      <button
        type="button"
        title={t('devices_cancel')}
        aria-label={t('devices_cancel')}
        onClick={onClose}
        className="device-commands-close"
        data-testid={childTestId(testId, 'close')}
      >
        <X size={20} />
      </button>
    </div>
  );
};

/** identify: chip id, IP, MAC, ... as a small table. */
const IdentityTable = ({ testId, entries }: { testId: string; entries: [string, string][] }) => {
  const { t } = useTranslation();
  return (
    <table
      className="device-commands-identity"
      data-testid={childTestId(testId, 'identity')}
    >
      <tbody>
        {entries.map(([key, value]) => (
          <tr
            key={key}
            {...repeatedTestId(`${testId}-identity-row`, key)}
          >
            <td className="device-commands-cell device-commands-cell--key">
              {t(`device_commands_identity_${key}`, {
                defaultValue: key,
              })}
            </td>
            <td className="device-commands-cell device-commands-cell--value font-monospace">
              {value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/** A command's result (superusers): a table, a text, or JSON - a config can be edited and sent back. */
export const ResultSection = ({
  testId,
  result,
  canUpdate,
  onEdit,
  onHide,
}: {
  testId: string;
  result: CommandResult;
  canUpdate: boolean;
  onEdit: (config: { content: string; path?: string }) => void;
  onHide: () => void;
}) => {
  const { t } = useTranslation();
  // Text results (config, logs) are shown as text; only a config can be sent back as update.
  const resultText = configContent(result.value);
  const resultConfig = result.command === 'get_config' ? resultText : null;
  const resultEntries = resultText ? null : flatEntries(result.value);
  return (
    <div data-testid={childTestId(testId, 'result')}>
      <div className="device-commands-section-title device-commands-section-title--split">
        <span>
          {t('device_commands_result_title', {
            command: t(`device_command_${result.command}`),
            id: result.id,
          })}
        </span>
        <span className="device-commands-result-actions">
          {resultConfig && canUpdate && (
            <PillButton
              variant="ghost"
              label={t('device_commands_result_edit')}
              testId={childTestId(testId, 'result-edit')}
              onClick={() => onEdit(resultConfig)}
            />
          )}
          <PillButton
            variant="ghost"
            label={t('device_commands_result_hide')}
            onClick={onHide}
            testId={childTestId(testId, 'result-hide')}
          />
        </span>
      </div>
      {resultEntries ? (
        <IdentityTable testId={testId} entries={resultEntries} />
      ) : (
        <pre className="device-commands-result">
          {resultText
            ? resultText.content
            : JSON.stringify(result.value, null, 2)}
        </pre>
      )}
    </div>
  );
};

type HistoryActions = {
  canEdit: boolean;
  isSuperuser: boolean;
  onCancel: (command: DeviceCommand) => void;
  onShowResult: (command: DeviceCommand) => void;
};

const StatusChip = ({ testId, command }: { testId: string; command: DeviceCommand }) => {
  const { t } = useTranslation();
  return (
    <span
      title={command.error ?? undefined}
      data-testid={childTestId(testId, 'status')}
      data-test-key={command.id}
      className={`device-commands-status device-commands-status--${command.status}`}
    >
      {t(`device_commands_status_${command.status}`)}
    </span>
  );
};

type RowProps = { testId: string; command: DeviceCommand };

/** The command's name and id, its redacted payload summary and its error. */
const CommandCell = ({ testId, command }: RowProps) => {
  const { t } = useTranslation();
  const summary = summaryText(t, command);
  return (
    <td className="device-commands-cell">
      <div className="device-commands-name">
        {t(`device_command_${command.command}`)}{' '}
        <span className="device-commands-id">#{command.id}</span>
      </div>
      {summary && (
        <div className="device-commands-hint font-monospace">{summary}</div>
      )}
      {command.error && (
        <div
          className="device-commands-error"
          data-testid={childTestId(testId, 'error')}
          data-test-key={command.id}
        >
          {command.error}
        </div>
      )}
    </td>
  );
};

/** Cancel (pending, editors) and show result (superusers). */
const RowActionsCell = ({
  testId,
  command,
  canEdit,
  isSuperuser,
  onCancel,
  onShowResult,
}: HistoryActions & RowProps) => {
  const { t } = useTranslation();
  return (
    <td className="device-commands-cell device-commands-cell--nowrap device-commands-cell--end">
      {command.status === 'pending' && canEdit && (
        <PillButton
          variant="ghost"
          label={t('device_commands_cancel')}
          onClick={() => onCancel(command)}
          testId={childTestId(testId, 'cancel')}
          testKey={String(command.id)}
        />
      )}
      {command.has_result && isSuperuser && (
        <PillButton
          variant="ghost"
          label={t('device_commands_show_result')}
          onClick={() => onShowResult(command)}
          testId={childTestId(testId, 'show-result')}
          testKey={String(command.id)}
        />
      )}
    </td>
  );
};

const HistoryRow = (props: HistoryActions & RowProps) => {
  const { testId, command } = props;
  const { t } = useTranslation();
  return (
    <tr {...repeatedTestId(`${testId}-history-row`, command.id)}>
      <CommandCell testId={testId} command={command} />
      <td className="device-commands-cell">
        <StatusChip testId={testId} command={command} />
      </td>
      <td className="device-commands-cell device-commands-cell--nowrap">
        {time(command.created)}
        {command.created_by && (
          <div className="device-commands-hint">{command.created_by}</div>
        )}
      </td>
      <td className="device-commands-cell device-commands-cell--nowrap">
        {finishedText(t, command)}
      </td>
      <RowActionsCell {...props} />
    </tr>
  );
};

/** The device's commands, newest first, with cancel (pending) and result (superusers). */
export const HistorySection = ({
  testId,
  data,
  ...actions
}: HistoryActions & { testId: string; data: CommandsResponse }) => {
  const { t } = useTranslation();
  const commands = data.commands ?? [];
  return (
    <div>
      <div className="device-commands-section-title">
        {t('device_commands_history')}
      </div>
      {commands.length === 0 ? (
        <div
          className="device-commands-empty"
          data-testid={childTestId(testId, 'empty')}
        >
          {t('device_commands_none')}
        </div>
      ) : (
        <div className="device-commands-scroll">
          <table
            className="device-commands-table"
            data-testid={childTestId(testId, 'history')}
          >
            <thead>
              <tr>
                <th className="device-commands-th">
                  {t('device_commands_col_command')}
                </th>
                <th className="device-commands-th">
                  {t('device_commands_col_status')}
                </th>
                <th className="device-commands-th">
                  {t('device_commands_col_created')}
                </th>
                <th className="device-commands-th">
                  {t('device_commands_col_finished')}
                </th>
                <th className="device-commands-th" />
              </tr>
            </thead>
            <tbody>
              {commands.map((command) => (
                <HistoryRow key={command.id} testId={testId} command={command} {...actions} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="device-commands-hint device-commands-privacy">
        {t('device_commands_privacy', { days: data.result_ttl_days })}
      </div>
    </div>
  );
};
