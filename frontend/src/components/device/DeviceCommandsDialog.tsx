import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { staffFlags } from '../../main/access';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import DeviceFirmwareUpdate from './DeviceFirmwareUpdate';
import { SET_PARAMS } from './deviceParams';
import {
  type Ask,
  askTexts,
  type CommandDevice,
  type CommandsResponse,
  commandAllowed,
  type ParamRow,
  paramRow,
  updatePathOrDefault,
} from './deviceCommands';
import { LogsSection, ParamsSection, SendActions, UpdateSection } from './DeviceCommandsForms';
import { CommandsHeader, HistorySection, ResultSection } from './DeviceCommandsHistory';
import useConfigEditor, { type ConfigEditor } from './useConfigEditor';
import useDeviceCommands from './useDeviceCommands';
import { childTestId } from '../../testIds';
import './DeviceCommandsDialog.css';

type DialogProps = {
  device: CommandDevice;
  isSuperuser: boolean;
  canEdit: boolean;
  /** M5 devices: no firmware update panel, fewer set_params values. */
  isM5?: boolean;
  onClose: () => void;
  /** data-testid of the dialog; its parts are "<testId>-close", "-command", "-history-row", ... */
  testId?: string;
};

/** The ConfirmDialog's texts while nothing is asked. */
const NOTHING_ASKED = { title: '', message: '', confirm: '' };

/** The dialog's sections once the commands are loaded - each only where the user may use it. */
const CommandsBody = ({
  device,
  isSuperuser,
  canEdit,
  isM5,
  testId,
  data,
  commands,
  editor,
  params,
  setParams,
}: Required<Omit<DialogProps, 'onClose'>> & {
  data: CommandsResponse;
  commands: ReturnType<typeof useDeviceCommands>;
  editor: ConfigEditor;
  params: ParamRow[];
  setParams: (params: ParamRow[]) => void;
}) => {
  const auth = useAuth();
  // Firmware updates: staff only (the backend's is_staff_admin).
  const { isStaffOrSuperuser: isStaff } = staffFlags(auth?.user);
  const { busy, setAsk, result, setResult, query, load, queue, showResult } = commands;
  const allowed = (command: string) => canEdit && commandAllowed(data, command);
  // Sending files (the config, with credentials): superusers only.
  const canUpdate = isSuperuser && allowed('update');

  return (
    <>
      {canEdit && (
        <SendActions
          testId={testId}
          busy={busy}
          allowed={allowed}
          canUpdate={canUpdate}
          updateOpen={editor.open}
          onToggleUpdate={() => editor.setOpen(!editor.open)}
          onRestart={() => setAsk({ kind: 'restart' })}
          onQueue={(command) => queue(command)}
        />
      )}

      {canEdit && isStaff && !isM5 && (
        <DeviceFirmwareUpdate
          deviceId={device.id}
          deviceName={device.display_name || device.raw_hash}
          query={query}
          onChanged={load}
          testId={childTestId(testId, 'firmware')}
        />
      )}

      {allowed('logs') && (
        <LogsSection
          testId={testId}
          busy={busy}
          onQueue={(payload, payloads) => queue('logs', payload, undefined, payloads)}
        />
      )}

      {allowed('set_params') && (
        <ParamsSection
          testId={testId}
          params={params}
          setParams={setParams}
          isM5={isM5}
          busy={busy}
          onSend={() => setAsk({ kind: 'send-params' })}
        />
      )}

      {canUpdate && editor.open && (
        <UpdateSection
          testId={testId}
          path={editor.path}
          content={editor.content}
          onPath={editor.setPath}
          onContent={editor.setContent}
          busy={busy}
          onSend={() => setAsk({ kind: 'send-update' })}
          onClose={() => editor.setOpen(false)}
        />
      )}

      {result && (
        <ResultSection
          testId={testId}
          result={result}
          canUpdate={canUpdate}
          onEdit={(config) => {
            editor.edit(config);
            setResult(null);
          }}
          onHide={() => setResult(null)}
        />
      )}

      <HistorySection
        testId={testId}
        data={data}
        canEdit={canEdit}
        isSuperuser={isSuperuser}
        onCancel={(command) => setAsk({ kind: 'cancel-command', command })}
        onShowResult={showResult}
      />
    </>
  );
};

/**
 * Commands of one controller (device overview, staff): queue them for its
 * next poll of sample/cc and follow whether they ran. The backend keeps
 * payloads encrypted until the controller took them and lists only a
 * redacted summary; results (get_config: the whole config) are shown to
 * superusers on request.
 */
const DeviceCommandsDialog = ({
  device,
  isSuperuser,
  canEdit,
  isM5 = false,
  onClose,
  testId = 'device-commands',
}: DialogProps) => {
  const { t } = useTranslation();
  const commands = useDeviceCommands(device);
  const { data, ask, setAsk, queue, cancel } = commands;
  const [params, setParams] = useState<ParamRow[]>([
    paramRow(SET_PARAMS[0].key),
  ]);
  const editor = useConfigEditor();
  const deviceName = device.display_name || device.raw_hash;

  /** What a confirmed Ask does. */
  const run = (pending: Ask) => {
    if (pending.kind === 'cancel-command') {
      cancel(pending.command);
      return;
    }
    const actions = {
      'send-update': () =>
        queue('update', { path: updatePathOrDefault(editor.path), content: editor.content }, editor.clear),
      'send-params': () =>
        queue('set_params', Object.fromEntries(params.map(({ key, value }) => [key, value]))),
      restart: () => queue('restart'),
    };
    actions[pending.kind]();
  };

  const confirmAsk = () => {
    if (ask) {
      run(ask);
      setAsk(null);
    }
  };
  const asked = ask
    ? askTexts(t, ask, { deviceName, updatePath: editor.path, updateContent: editor.content, params })
    : NOTHING_ASKED;
  const cancelAsked = ask?.kind === 'cancel-command';

  return (
    <>
      <div
        onClick={onClose}
        className="progeo-dialog-backdrop"
        data-testid={childTestId(testId, 'backdrop')}
      >
        <div
          role="dialog"
          aria-label={t('device_commands_title')}
          onClick={(event) => event.stopPropagation()}
          className="device-commands-dialog"
          data-testid={testId}
        >
          <CommandsHeader testId={testId} deviceName={deviceName} data={data} onClose={onClose} />

          {data ? (
            <CommandsBody
              device={device}
              isSuperuser={isSuperuser}
              canEdit={canEdit}
              isM5={isM5}
              testId={testId}
              data={data}
              commands={commands}
              editor={editor}
              params={params}
              setParams={setParams}
            />
          ) : (
            <div
              className="device-commands-loading"
              data-testid={childTestId(testId, 'loading')}
            >
              <Spinner animation="border" />
            </div>
          )}
        </div>
      </div>
      {/* After the dialog's backdrop, not in it: on top of it, and a click on
          its own backdrop doesn't bubble into the one that closes the dialog. */}
      <ConfirmDialog
        show={ask !== null}
        title={asked.title}
        message={asked.message}
        confirmLabel={asked.confirm}
        cancelLabel={
          cancelAsked
            ? t('device_commands_keep_command')
            : t('devices_cancel')
        }
        danger={!cancelAsked}
        onConfirm={confirmAsk}
        onCancel={() => setAsk(null)}
        testId={childTestId(testId, `${ask?.kind ?? 'action'}-dialog`)}
      />
    </>
  );
};

export default DeviceCommandsDialog;
