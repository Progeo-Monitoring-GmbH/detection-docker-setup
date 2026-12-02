import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import { SET_PARAMS } from './deviceParams';
import { type Ask, askTexts, type CommandDevice, type ParamRow, paramRow, updatePathOrDefault } from './deviceCommands';
import CommandsBody from './DeviceCommandsBody';
import { CommandsHeader } from './DeviceCommandsHistory';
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

/** The pending Ask: its ConfirmDialog texts and what confirming it does. */
const useAskConfirm = (
  commands: ReturnType<typeof useDeviceCommands>,
  editor: ConfigEditor,
  params: ParamRow[],
  deviceName: string,
) => {
  const { t } = useTranslation();
  const { ask, setAsk, queue, cancel } = commands;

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

  return { asked, confirmAsk };
};

/**
 * The confirmation of an Ask. After the dialog's backdrop, not in it: on top
 * of it, and a click on its own backdrop doesn't bubble into the one that
 * closes the dialog.
 */
const AskConfirmDialog = ({
  ask,
  asked,
  onConfirm,
  onCancel,
  testId,
}: {
  ask: Ask | null;
  asked: typeof NOTHING_ASKED;
  onConfirm: () => void;
  onCancel: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const cancelAsked = ask?.kind === 'cancel-command';
  return (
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
      onConfirm={onConfirm}
      onCancel={onCancel}
      testId={childTestId(testId, `${ask?.kind ?? 'action'}-dialog`)}
    />
  );
};

/** Shown until the commands are loaded. */
const CommandsLoading = ({ testId }: { testId: string }) => (
  <div
    className="device-commands-loading"
    data-testid={childTestId(testId, 'loading')}
  >
    <Spinner animation="border" />
  </div>
);

/** The dialog over its backdrop; a click on the backdrop closes it. */
const CommandsDialogFrame = ({
  testId,
  onClose,
  children,
}: {
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) => {
  const { t } = useTranslation();
  return (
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
        {children}
      </div>
    </div>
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
  const commands = useDeviceCommands(device);
  const { data, ask, setAsk } = commands;
  const [params, setParams] = useState<ParamRow[]>([
    paramRow(SET_PARAMS[0].key),
  ]);
  const editor = useConfigEditor();
  const deviceName = device.display_name || device.raw_hash;
  const { asked, confirmAsk } = useAskConfirm(commands, editor, params, deviceName);

  return (
    <>
      <CommandsDialogFrame testId={testId} onClose={onClose}>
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
          <CommandsLoading testId={testId} />
        )}
      </CommandsDialogFrame>
      <AskConfirmDialog
        ask={ask}
        asked={asked}
        onConfirm={confirmAsk}
        onCancel={() => setAsk(null)}
        testId={testId}
      />
    </>
  );
};

export default DeviceCommandsDialog;
