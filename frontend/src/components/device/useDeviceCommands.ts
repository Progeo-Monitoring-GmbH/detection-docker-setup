import { useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import usePolledGet from './usePolledGet';
import {
  type Ask,
  type CommandDevice,
  type CommandResult,
  type CommandsResponse,
  type DeviceCommand,
  OPEN_STATUSES,
  queueBody,
} from './deviceCommands';

const REFRESH_MS = 5000;

/** The endpoints of one controller's commands: `base` + "<...>/" + `query`. */
type CommandsUrl = { base: string; query: string };

/** Queues a command; `busy` is the one on its way. */
const useCommandQueue = (
  { base, query }: CommandsUrl,
  load: () => void,
  setAsk: (ask: Ask | null) => void,
) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [busy, setBusy] = useState<string | null>(null);

  const commandLabel = (command: string) => t(`device_command_${command}`);

  /** `payload`, or `payloads` to queue the command once per entry (logs of a whole day). */
  const queue = (
    command: string,
    payload?: unknown,
    onQueued?: () => void,
    payloads?: unknown[],
  ) => {
    setBusy(command);
    setAsk(null);
    void axiosConfig.perform_post(
      auth,
      `${base}queue/${query}`,
      queueBody(command, payload, payloads),
      () => {
        setBusy(null);
        showSuccessBar(
          enqueueSnackbar,
          t('device_commands_queued', { command: commandLabel(command) }),
        );
        onQueued?.();
        load();
      },
      (error) => {
        setBusy(null);
        showRequestError(
          enqueueSnackbar,
          t('device_commands_queue_failed', { command: commandLabel(command) }),
          error,
        );
      },
    );
  };

  return { busy, queue };
};

/** A command's result (superusers), fetched on request. */
const useCommandResult = ({ base, query }: CommandsUrl) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [result, setResult] = useState<CommandResult | null>(null);

  const showResult = (command: DeviceCommand) => {
    void axiosConfig.perform_get(
      auth,
      `${base}${command.id}/result/${query}`,
      (response) =>
        setResult({
          id: command.id,
          command: command.command,
          value: response?.data?.result,
        }),
      (error) =>
        showRequestError(
          enqueueSnackbar,
          t('device_commands_result_failed'),
          error,
        ),
    );
  };

  return { result, setResult, showResult };
};

/**
 * The commands of one controller: polls its list while a command is open,
 * queues and cancels commands and fetches a result (superusers). `ask` is
 * what waits for the dialog's ConfirmDialog.
 */
const useDeviceCommands = (device: CommandDevice) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<CommandsResponse | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const query = device.location ? `?location=${device.location}` : '';
  const base = `/v1/device/${device.id}/commands/`;

  const load = usePolledGet<CommandsResponse>(
    `${base}${query}`,
    (next) => {
      setData(next);
      // Follow open commands until the controller answered.
      return Boolean(
        next?.commands?.some((command) => OPEN_STATUSES.has(command.status)),
      );
    },
    (error) =>
      showRequestError(
        enqueueSnackbar,
        t('device_commands_load_failed'),
        error,
      ),
    REFRESH_MS,
    [device.id, device.location],
  );
  const url = { base, query };
  const { busy, queue } = useCommandQueue(url, load, setAsk);
  const { result, setResult, showResult } = useCommandResult(url);

  const cancel = (command: DeviceCommand) => {
    void axiosConfig.perform_post(
      auth,
      `${base}${command.id}/cancel/${query}`,
      {},
      () => load(),
      (error) =>
        showRequestError(
          enqueueSnackbar,
          t('device_commands_cancel_failed'),
          error,
        ),
    );
  };

  return { data, busy, ask, setAsk, result, setResult, query, load, queue, cancel, showResult };
};

export default useDeviceCommands;
