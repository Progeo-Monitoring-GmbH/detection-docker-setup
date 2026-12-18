/// <reference types="w3c-web-serial" />
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import type { ModuleConfig } from './moduleFlashApi';
import { flashResultUrl } from './moduleFlashApi';
import {
  type ChipConnection,
  WrongChipError,
  connectChip,
  releaseChip,
  writeImages,
} from './moduleFlasher';
import {
  type FirmwareBundle,
  type FlashJob,
  type FlashResult,
  type FlashStep,
  FlashFailure,
  PORT_AGAIN_MS,
  call,
  configureOverConsole,
  failureMessage,
  pickPort,
  startFlash,
} from './moduleFlashSteps';
import { findPortAgain } from './moduleSerial';

export type FlashPhase = 'connect' | 'connecting' | 'choose' | 'flashing' | 'reconnect' | 'done' | 'failed';
export type FlashChip = { chip: string; mac: string; moduleId: string };

/**
 * The flash of one module (ModuleFlashModal): connect - the chip names the
 * module -, flash, the port picked again after the reboot if it doesn't come
 * back by itself. The config line only lives in `pending`.
 */
export const useModuleFlash = (onHide: () => void, onFlashed: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [phase, setPhase] = useState<FlashPhase>('connect');
  const [chip, setChip] = useState<FlashChip | null>(null);
  const [step, setStep] = useState<FlashStep | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FlashResult | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const connection = useRef<ChipConnection | null>(null);
  const port = useRef<SerialPort | null>(null);
  // While the module reboots and the port must be picked again: what is left to do.
  const pending = useRef<FlashJob | null>(null);
  const mounted = useRef(true);

  const addLog = useCallback((line: string) => setLog((old) => [...old.slice(-200), line]), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void releaseChip(connection.current);
      connection.current = null;
    };
  }, []);

  const connect = async () => {
    setError(null);
    setLog([]);
    const picked = await pickPort();
    if (!picked) {
      return;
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
  const configure = (target: SerialPort) => {
    const job = pending.current!;
    return configureOverConsole(target, job, t, setStep, async (done) => {
      setStep('report');
      await report(job.flash, { ok: true, fw: done.fw });
      pending.current = null;
      setResult(done);
      setPhase('done');
      onFlashed();
    });
  };

  const fail = async (flash: number | null, err: unknown) => {
    const message = failureMessage(t, err);
    setError(message);
    setPhase('failed');
    pending.current = null;
    if (flash !== null) {
      await report(flash, { ok: false, fehler: message }).catch(() => undefined);
      onFlashed();
    }
  };

  const flash = async (config: ModuleConfig | undefined, bundle: FirmwareBundle | undefined) => {
    if (!chip || !config || !bundle || !connection.current) {
      return;
    }
    setError(null);
    setPhase('flashing');
    setProgress(0);
    let flashId: number | null = null;
    try {
      const { segments, job } = await startFlash(auth, chip.moduleId, config, bundle, setStep);
      flashId = job.flash;
      pending.current = job;
      setStep('write');
      const current = connection.current;
      connection.current = null;
      await writeImages(current, segments, setProgress);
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
    const picked = await pickPort();
    if (!picked) {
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

  return { phase, chip, step, progress, error, setError, result, log, busy, connect, flash, pickAgain, close };
};
