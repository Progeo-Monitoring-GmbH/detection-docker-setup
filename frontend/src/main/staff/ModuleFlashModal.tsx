/// <reference types="w3c-web-serial" />
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, ProgressBar, Spinner } from 'react-bootstrap';
import { CheckCircleFill, Usb } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError } from '../manusensor/manusensorApi';
import { FactorySensorModal } from './FactorySensorModalFrame';
import { BundleError, checkBundle } from './firmwareBundle';
import type { MeasuringModule } from './measuringModules';
import {
  type FirmwareBundles,
  type FlashStart,
  type ModuleConfigs,
  LCD349_FIRMWARE_URL,
  MODULE_CONFIGS_URL,
  firmwareFileUrl,
  flashResultUrl,
  flashUrl,
} from './moduleFlashApi';
import {
  type ChipConnection,
  ESPRESSIF_USB_VENDOR,
  WrongChipError,
  connectChip,
  releaseChip,
  writeImages,
} from './moduleFlasher';
import { ConsoleTimeout, ModuleConsole, findPortAgain } from './moduleSerial';

type Props = {
  /** The inventory - to name the module the chip turns out to be. */
  modules: MeasuringModule[];
  onHide: () => void;
  /** A module was flashed (or tried): the inventory is out of date. */
  onFlashed: () => void;
};

type Phase = 'connect' | 'connecting' | 'choose' | 'flashing' | 'reconnect' | 'done' | 'failed';
export type FlashStep = 'download' | 'start' | 'write' | 'reboot' | 'config' | 'report';
const STEPS: FlashStep[] = ['download', 'start', 'write', 'reboot', 'config', 'report'];

const BOOT_TIMEOUT_MS = 30000;
const BOOT_POLL_MS = 2000;
const CONFIG_TIMEOUT_MS = 10000;
const PORT_AGAIN_MS = 15000;

/** A step that failed - with the text for the user and for the backend's flash record. */
class FlashFailure extends Error {}

export const hasWebSerial = () => typeof navigator !== 'undefined' && 'serial' in navigator;

/** The axios helpers as promises. */
const call = <T,>(run: (ok: (response: { data: T }) => void, fail: (error: unknown) => void) => void) =>
  new Promise<T>((resolve, reject) => run((response) => resolve(response.data), reject));

/**
 * Flash a display measuring module (ESP32S3_LCD349_Rx) over USB (Chrome/Edge,
 * Web Serial): connect - the chip names the module (ID from its MAC) -, pick
 * a configuration and the firmware, then: bundle checked, the backend makes
 * the module's token and config line, the images written, the module
 * rebooted and configured over its console, the result reported. The config
 * line (token, passwords) only lives in this function's variables.
 */
const ModuleFlashModal = ({ modules, onHide, onFlashed }: Props) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [phase, setPhase] = useState<Phase>('connect');
  const [configs, setConfigs] = useState<ModuleConfigs | null>(null);
  const [firmware, setFirmware] = useState<FirmwareBundles | null>(null);
  const [configId, setConfigId] = useState<number | null>(null);
  const [bundleId, setBundleId] = useState<string | null>(null);
  const [chip, setChip] = useState<{ chip: string; mac: string; moduleId: string } | null>(null);
  const [step, setStep] = useState<FlashStep | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ fw: string; wlan: string[]; config: string } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const connection = useRef<ChipConnection | null>(null);
  const port = useRef<SerialPort | null>(null);
  // While the module reboots and the port must be picked again: what is left to do.
  const pending = useRef<{ flash: number; line: string; server: string; version: number } | null>(null);
  const mounted = useRef(true);

  const addLog = useCallback((line: string) => setLog((old) => [...old.slice(-200), line]), []);

  useEffect(() => {
    mounted.current = true;
    void axiosConfig.perform_get(
      auth,
      MODULE_CONFIGS_URL,
      (response: { data: ModuleConfigs }) => {
        setConfigs(response.data);
        const active = response.data.konfigurationen.filter((config) => !config.archiviert_am);
        setConfigId((old) => old ?? (active.length === 1 ? active[0].id : null));
      },
      (err: unknown) => setError(apiError(err)?.meldung ?? t('mf_load_failed')),
    );
    void axiosConfig.perform_get(
      auth,
      LCD349_FIRMWARE_URL,
      (response: { data: FirmwareBundles }) => {
        setFirmware(response.data);
        setBundleId((old) => old ?? response.data.vorgabe);
      },
      (err: unknown) => setError(apiError(err)?.meldung ?? t('mf_load_failed')),
    );
    return () => {
      mounted.current = false;
      void releaseChip(connection.current);
      connection.current = null;
    };
  }, [auth, t]);

  const known = chip ? modules.find((module) => module.modul === chip.moduleId) : undefined;
  const retired = !!known?.ausgemustert_am;
  const activeConfigs = configs?.konfigurationen.filter((config) => !config.archiviert_am) ?? [];
  const chosenConfig = activeConfigs.find((config) => config.id === configId);
  const chosenBundle = firmware?.bundles.find((bundle) => bundle.id === bundleId);

  const connect = async () => {
    setError(null);
    setLog([]);
    let picked: SerialPort;
    try {
      picked = await navigator.serial.requestPort({ filters: [{ usbVendorId: ESPRESSIF_USB_VENDOR }] });
    } catch {
      return; // no port picked
    }
    port.current = picked;
    setPhase('connecting');
    try {
      const connected = await connectChip(picked, addLog);
      if (!mounted.current) {
        await releaseChip(connected);
        return;
      }
      connection.current = connected;
      setChip({ chip: connected.chip, mac: connected.mac, moduleId: connected.moduleId });
      setPhase('choose');
    } catch (err) {
      setPhase('connect');
      setError(
        err instanceof WrongChipError
          ? t('mf_wrong_chip', { chip: err.chip })
          : t('mf_connect_failed', { error: String(err) }),
      );
    }
  };

  const report = (flash: number, body: { ok: boolean; fehler?: string; fw?: string }) =>
    call((ok, fail) => void axiosConfig.perform_post(auth, flashResultUrl(chip!.moduleId, flash), body, ok, fail));

  /** Reboot and console part - also after the port was picked again. */
  const configure = async (target: SerialPort) => {
    const job = pending.current!;
    const moduleConsole = new ModuleConsole(target);
    try {
      setStep('reboot');
      await moduleConsole.open();
      try {
        await moduleConsole.configCommand('config?', BOOT_TIMEOUT_MS, BOOT_POLL_MS);
      } catch (err) {
        throw err instanceof ConsoleTimeout ? new FlashFailure(t('mf_no_boot')) : err;
      }
      setStep('config');
      let answer;
      try {
        answer = await moduleConsole.configCommand(job.line, CONFIG_TIMEOUT_MS);
      } catch (err) {
        throw err instanceof ConsoleTimeout ? new FlashFailure(t('mf_no_answer')) : err;
      }
      if (!answer.ok) {
        throw new FlashFailure(t('mf_config_refused', { reason: answer.msg }));
      }
      const sent = JSON.parse(job.line.slice('config '.length)) as { wlan: { ssid: string }[] };
      const state = answer.state;
      const fits =
        state.token &&
        state.server === job.server &&
        state.cfg.version === job.version &&
        JSON.stringify(state.wlan) === JSON.stringify(sent.wlan.map((network) => network.ssid));
      if (!fits) {
        throw new FlashFailure(t('mf_config_mismatch'));
      }
      setStep('report');
      await report(job.flash, { ok: true, fw: answer.fw });
      pending.current = null;
      setResult({ fw: answer.fw, wlan: state.wlan, config: state.cfg.name });
      setPhase('done');
      onFlashed();
    } finally {
      await moduleConsole.close();
    }
  };

  const fail = async (flash: number | null, err: unknown) => {
    const message =
      err instanceof FlashFailure
        ? err.message
        : err instanceof BundleError
          ? t(`mf_bundle_${err.problem}`)
          : (apiError(err)?.meldung ?? String(err));
    setError(message);
    setPhase('failed');
    pending.current = null;
    if (flash !== null) {
      await report(flash, { ok: false, fehler: message }).catch(() => undefined);
      onFlashed();
    }
  };

  const flash = async () => {
    if (!chip || !chosenConfig || !chosenBundle || !connection.current) {
      return;
    }
    setError(null);
    setPhase('flashing');
    setProgress(0);
    let flashId: number | null = null;
    try {
      setStep('download');
      const zip = await call<ArrayBuffer>(
        (ok, failed) =>
          void axiosConfig.perform_get(auth, firmwareFileUrl(chosenBundle.id), ok, failed, {
            responseType: 'arraybuffer',
          }),
      );
      const checked = checkBundle(new Uint8Array(zip), chosenBundle);
      setStep('start');
      const started = await call<FlashStart>(
        (ok, failed) =>
          void axiosConfig.perform_post(
            auth,
            flashUrl(chip.moduleId),
            { konfig: chosenConfig.id, bundle: chosenBundle.id },
            ok,
            failed,
          ),
      );
      flashId = started.flash;
      pending.current = {
        flash: started.flash,
        line: started.config_line,
        server: started.server,
        version: chosenConfig.version,
      };
      setStep('write');
      const current = connection.current;
      connection.current = null;
      await writeImages(current, checked.segments, setProgress);
      setStep('reboot');
      const again = await findPortAgain(port.current!, PORT_AGAIN_MS);
      if (!again) {
        setPhase('reconnect');
        return;
      }
      await configure(again);
    } catch (err) {
      await fail(flashId, err);
    }
  };

  const pickAgain = async () => {
    const job = pending.current;
    if (!job) {
      return;
    }
    let picked: SerialPort;
    try {
      picked = await navigator.serial.requestPort({ filters: [{ usbVendorId: ESPRESSIF_USB_VENDOR }] });
    } catch {
      return;
    }
    setPhase('flashing');
    try {
      await configure(picked);
    } catch (err) {
      await fail(job.flash, err);
    }
  };

  const giveUp = async () => {
    const job = pending.current;
    if (job) {
      await fail(job.flash, new FlashFailure(t('mf_port_lost')));
    } else {
      onHide();
    }
  };

  const busy = phase === 'connecting' || phase === 'flashing';
  const close = () => {
    if (phase === 'reconnect') {
      void giveUp().then(onHide);
    } else if (!busy) {
      onHide();
    }
  };

  const footer = (
    <Modal.Footer>
      <Button variant="outline-secondary" onClick={close} disabled={busy} data-testid="module-flash-close">
        {phase === 'done' ? t('mf_close') : t('fs_cancel')}
      </Button>
      {(phase === 'connect' || phase === 'connecting') && (
        <Button variant="primary" onClick={() => void connect()} disabled={busy} data-testid="module-flash-connect">
          {phase === 'connecting' ? <Spinner size="sm" className="me-2" /> : <Usb className="me-2" />}
          {t('mf_connect')}
        </Button>
      )}
      {phase === 'choose' && (
        <Button
          variant="primary"
          onClick={() => void flash()}
          disabled={!chosenConfig || !chosenBundle || retired}
          data-testid="module-flash-start"
        >
          {t('mf_flash', { modul: chip?.moduleId })}
        </Button>
      )}
      {phase === 'reconnect' && (
        <Button variant="primary" onClick={() => void pickAgain()} data-testid="module-flash-pick-again">
          <Usb className="me-2" />
          {t('mf_pick_again')}
        </Button>
      )}
    </Modal.Footer>
  );

  return (
    <FactorySensorModal title={t('mf_title')} testId="module-flash-modal" onHide={close} footer={footer}>
      <p className="staff-insights-subtitle">{t('mf_intro')}</p>
      {chip && (
        <Alert variant={retired ? 'warning' : 'light'} data-testid="module-flash-chip">
          <strong>{t('mf_module', { modul: chip.moduleId })}</strong> · {chip.chip} · MAC {chip.mac}
          <div>
            {known
              ? retired
                ? t('mf_module_retired')
                : t('mf_module_known', { name: known.name || chip.moduleId, firmware: known.firmware ?? '–' })
              : t('mf_module_new')}
          </div>
        </Alert>
      )}
      {phase === 'choose' && (
        <Form className="fs-form" onSubmit={(event) => event.preventDefault()}>
          <Form.Group>
            <Form.Label>{t('mf_field_config')}</Form.Label>
            <Form.Select
              value={configId ?? ''}
              onChange={(event) => setConfigId(event.target.value ? Number(event.target.value) : null)}
              data-testid="module-flash-config"
            >
              <option value="">{t('mf_choose')}</option>
              {activeConfigs.map((config) => (
                <option key={config.id} value={config.id}>
                  {config.name} (v{config.version})
                </option>
              ))}
            </Form.Select>
            {chosenConfig && (
              <Form.Text>
                {t('mf_config_networks', { names: chosenConfig.wlan.map((network) => network.ssid).join(', ') || '–' })}
              </Form.Text>
            )}
            {configs && activeConfigs.length === 0 && <Form.Text>{t('mf_no_configs')}</Form.Text>}
          </Form.Group>
          <Form.Group>
            <Form.Label>{t('mf_field_firmware')}</Form.Label>
            <Form.Select
              value={bundleId ?? ''}
              onChange={(event) => setBundleId(event.target.value || null)}
              data-testid="module-flash-bundle"
            >
              <option value="">{t('mf_choose')}</option>
              {firmware?.bundles.map((bundle) => (
                <option key={bundle.id} value={bundle.id}>
                  {bundle.firmware ?? bundle.id}
                  {bundle.latest_in.length ? ` (${bundle.latest_in.join(', ')})` : ''}
                </option>
              ))}
            </Form.Select>
            {firmware && firmware.bundles.length === 0 && <Form.Text>{t('mf_no_firmware')}</Form.Text>}
          </Form.Group>
        </Form>
      )}
      {(phase === 'flashing' || phase === 'reconnect' || phase === 'failed' || phase === 'done') && step && (
        <ol className="mb-3" data-testid="module-flash-steps">
          {STEPS.map((name) => {
            const index = STEPS.indexOf(name);
            const now = STEPS.indexOf(step);
            const done = phase === 'done' || index < now;
            return (
              <li key={name} className={index === now && phase !== 'done' ? 'fw-bold' : done ? '' : 'text-muted'}>
                {done && <CheckCircleFill className="text-success me-1" size={12} />}
                {t(`mf_step_${name}`)}
                {name === 'write' && index === now && phase === 'flashing' && (
                  <ProgressBar
                    now={Math.round(progress * 100)}
                    label={`${Math.round(progress * 100)} %`}
                    className="mt-1"
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
      {phase === 'reconnect' && (
        <Alert variant="warning" data-testid="module-flash-reconnect">
          {t('mf_reconnect_hint')}
        </Alert>
      )}
      {phase === 'done' && result && (
        <Alert variant="success" data-testid="module-flash-done">
          {t('mf_done', {
            modul: chip?.moduleId,
            fw: result.fw,
            config: result.config,
            networks: result.wlan.join(', ') || '–',
          })}
        </Alert>
      )}
      {error && (
        <Alert variant="danger" data-testid="module-flash-error">
          {error}
        </Alert>
      )}
      {log.length > 0 && (
        <details className="mt-2">
          <summary>{t('mf_log')}</summary>
          <pre className="small mb-0" style={{ maxHeight: 200, overflow: 'auto' }} data-testid="module-flash-log">
            {log.join('\n')}
          </pre>
        </details>
      )}
    </FactorySensorModal>
  );
};

export default ModuleFlashModal;
