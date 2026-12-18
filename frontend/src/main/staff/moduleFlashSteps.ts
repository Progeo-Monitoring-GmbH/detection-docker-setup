/// <reference types="w3c-web-serial" />
import type { TFunction } from 'i18next';
import type { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError } from '../manusensor/manusensorApi';
import { BundleError, checkBundle } from './firmwareBundle';
import {
  type FirmwareBundles,
  type FlashStart,
  type ModuleConfig,
  firmwareFileUrl,
  flashUrl,
} from './moduleFlashApi';
import { ESPRESSIF_USB_VENDOR } from './moduleFlasher';
import { ConsoleTimeout, ModuleConsole } from './moduleSerial';

/**
 * The steps of flashing a display measuring module (ModuleFlashModal,
 * useModuleFlash) that need no React: the bundle fetched and checked, the
 * flash started at the backend, the module configured over its console.
 */

export type FlashStep = 'download' | 'start' | 'write' | 'reboot' | 'config' | 'report';
export const STEPS: FlashStep[] = ['download', 'start', 'write', 'reboot', 'config', 'report'];

export type FirmwareBundle = FirmwareBundles['bundles'][number];
/** What is left to do while the module reboots - the config line holds the token and passwords. */
export type FlashJob = { flash: number; line: string; server: string; version: number };
export type FlashResult = { fw: string; wlan: string[]; config: string };
type Auth = ReturnType<typeof useAuth>;
type ConfigState = Awaited<ReturnType<ModuleConsole['configCommand']>>['state'];

const BOOT_TIMEOUT_MS = 30000;
const BOOT_POLL_MS = 2000;
const CONFIG_TIMEOUT_MS = 10000;
export const PORT_AGAIN_MS = 15000;

/** A step that failed - with the text for the user and for the backend's flash record. */
export class FlashFailure extends Error {}

/** The axios helpers as promises. */
export const call = <T,>(run: (ok: (response: { data: T }) => void, fail: (error: unknown) => void) => void) =>
  new Promise<T>((resolve, reject) => run((response) => resolve(response.data), reject));

/** The user picks the module's USB port - null when they picked none. */
export const pickPort = async () => {
  try {
    return await navigator.serial.requestPort({ filters: [{ usbVendorId: ESPRESSIF_USB_VENDOR }] });
  } catch {
    return null;
  }
};

/** The text of a failed flash, for the user and the flash record. */
export const failureMessage = (t: TFunction, err: unknown) => {
  if (err instanceof FlashFailure) return err.message;
  if (err instanceof BundleError) return t(`mf_bundle_${err.problem}`);
  return apiError(err)?.meldung ?? String(err);
};

/** Download and check the bundle, then the backend makes the module's token and config line. */
export const startFlash = async (
  auth: Auth,
  moduleId: string,
  config: ModuleConfig,
  bundle: FirmwareBundle,
  setStep: (step: FlashStep) => void,
) => {
  setStep('download');
  const zip = await call<ArrayBuffer>(
    (ok, failed) =>
      void axiosConfig.perform_get(auth, firmwareFileUrl(bundle.id), ok, failed, {
        responseType: 'arraybuffer',
      }),
  );
  const checked = checkBundle(new Uint8Array(zip), bundle);
  setStep('start');
  const started = await call<FlashStart>(
    (ok, failed) =>
      void axiosConfig.perform_post(
        auth,
        flashUrl(moduleId),
        { konfig: config.id, bundle: bundle.id },
        ok,
        failed,
      ),
  );
  const job: FlashJob = {
    flash: started.flash,
    line: started.config_line,
    server: started.server,
    version: config.version,
  };
  return { segments: checked.segments, job };
};

/** A console command - its timeout becomes the failure the user reads. */
const answerOrFailure = async <T,>(command: () => Promise<T>, timeoutText: string) => {
  try {
    return await command();
  } catch (err) {
    throw err instanceof ConsoleTimeout ? new FlashFailure(timeoutText) : err;
  }
};

/** The module holds the token, server, version and networks sent. */
const configFits = (state: ConfigState, job: FlashJob) => {
  const sent = JSON.parse(job.line.slice('config '.length)) as { wlan: { ssid: string }[] };
  return Boolean(
    state.token &&
      state.server === job.server &&
      state.cfg.version === job.version &&
      JSON.stringify(state.wlan) === JSON.stringify(sent.wlan.map((network) => network.ssid)),
  );
};

/** Wait for the module's boot, send the config line, check what it holds - `done` runs before the console closes. */
export const configureOverConsole = async (
  target: SerialPort,
  job: FlashJob,
  t: TFunction,
  setStep: (step: FlashStep) => void,
  done: (result: FlashResult) => Promise<void>,
) => {
  const moduleConsole = new ModuleConsole(target);
  try {
    setStep('reboot');
    await moduleConsole.open();
    await answerOrFailure(
      () => moduleConsole.configCommand('config?', BOOT_TIMEOUT_MS, BOOT_POLL_MS),
      t('mf_no_boot'),
    );
    setStep('config');
    const answer = await answerOrFailure(
      () => moduleConsole.configCommand(job.line, CONFIG_TIMEOUT_MS),
      t('mf_no_answer'),
    );
    if (!answer.ok) {
      throw new FlashFailure(t('mf_config_refused', { reason: answer.msg }));
    }
    if (!configFits(answer.state, job)) {
      throw new FlashFailure(t('mf_config_mismatch'));
    }
    await done({ fw: answer.fw, wlan: answer.state.wlan, config: answer.state.cfg.name });
  } finally {
    await moduleConsole.close();
  }
};
