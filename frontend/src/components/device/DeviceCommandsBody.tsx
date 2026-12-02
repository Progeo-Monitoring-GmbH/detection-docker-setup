import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { staffFlags } from '../../main/access';
import DeviceFirmwareUpdate from './DeviceFirmwareUpdate';
import { type CommandDevice, type CommandsResponse, commandAllowed, type ParamRow } from './deviceCommands';
import { LogsSection, ParamsSection, SendActions, UpdateSection } from './DeviceCommandsForms';
import { HistorySection, ResultSection } from './DeviceCommandsHistory';
import type { ConfigEditor } from './useConfigEditor';
import type useDeviceCommands from './useDeviceCommands';
import { childTestId } from '../../testIds';

type CommandsBodyProps = {
  device: CommandDevice;
  isSuperuser: boolean;
  canEdit: boolean;
  /** M5 devices: no firmware update panel, fewer set_params values. */
  isM5: boolean;
  testId: string;
  data: CommandsResponse;
  commands: ReturnType<typeof useDeviceCommands>;
  editor: ConfigEditor;
  params: ParamRow[];
  setParams: (params: ParamRow[]) => void;
};

/** What the user may do here - derived once for all sections. */
type Access = {
  allowed: (command: string) => boolean;
  canUpdate: boolean;
};

/** Send buttons, the firmware update (staff) and the log request. */
const CommandSenders = ({
  device,
  canEdit,
  isM5,
  testId,
  commands,
  editor,
  allowed,
  canUpdate,
}: CommandsBodyProps & Access) => {
  const auth = useAuth();
  // Firmware updates: staff only (the backend's is_staff_admin).
  const { isStaffOrSuperuser: isStaff } = staffFlags(auth?.user);
  const { busy, setAsk, query, load, queue } = commands;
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
    </>
  );
};

/** The set_params and file editors, and a fetched result. */
const CommandEditors = ({
  isM5,
  testId,
  commands,
  editor,
  params,
  setParams,
  allowed,
  canUpdate,
}: CommandsBodyProps & Access) => {
  const { busy, setAsk, result, setResult } = commands;
  return (
    <>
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
    </>
  );
};

/** The dialog's sections once the commands are loaded - each only where the user may use it. */
const CommandsBody = (props: CommandsBodyProps) => {
  const { canEdit, isSuperuser, data, testId, commands } = props;
  const allowed = (command: string) => canEdit && commandAllowed(data, command);
  // Sending files (the config, with credentials): superusers only.
  const canUpdate = isSuperuser && allowed('update');
  const access = { allowed, canUpdate };

  return (
    <>
      <CommandSenders {...props} {...access} />
      <CommandEditors {...props} {...access} />
      <HistorySection
        testId={testId}
        data={data}
        canEdit={canEdit}
        isSuperuser={isSuperuser}
        onCancel={(command) => commands.setAsk({ kind: 'cancel-command', command })}
        onShowResult={commands.showResult}
      />
    </>
  );
};

export default CommandsBody;
