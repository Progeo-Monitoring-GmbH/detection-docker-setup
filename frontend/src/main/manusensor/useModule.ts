import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BleConnectError, BleModule, type ConnectionState, type ConnectProblem } from './bleModule';
import {
  AVERAGE_WINDOW_MS,
  averageLive,
  isoSeconds,
  type LiveSample,
  MEASURE_TIMEOUT_MS,
  type ModuleMessage,
  type RawMeasurement,
  type RStatus,
} from './moduleProtocol';

export type ModuleInfo = {
  dev: string | null;
  firmware: string | null;
  batteryMv: number | null;
  usb: boolean;
  nfcReady: boolean;
  /** Firmware 2.x (JSON with "v") - null until the first message tells. */
  v1: boolean | null;
};

/** A notice of the module for the page - a text key of the locale and its values. */
export type ModuleNotice = { key: string; values?: Record<string, string | number> };

export type ModuleState = {
  connection: ConnectionState;
  name: string | null;
  info: ModuleInfo;
  live: { r: number | null; status: RStatus } | null;
  /** The tag lying on the module (null: none). */
  tag: TagOnModule | null;
  measuring: boolean;
  notice: ModuleNotice | null;
  /** Why the last try to connect failed (with the browser's message) - null once connected. */
  problem: { kind: ConnectProblem; message: string } | null;
  /** Messages the link cut off - the browser's MTU is too small. */
  cutMessages: number;
};

const EMPTY_INFO: ModuleInfo = { dev: null, firmware: null, batteryMv: null, usb: false, nfcReady: true, v1: null };

const INITIAL: ModuleState = {
  connection: 'getrennt',
  name: null,
  info: EMPTY_INFO,
  live: null,
  tag: null,
  measuring: false,
  notice: null,
  problem: null,
  cutMessages: 0,
};

/** "XIAO-R-A1B2C3" -> "A1B2C3" (old firmware doesn't send its ID). */
const devOfName = (name: string | null) => /^XIAO-R-([0-9A-Fa-f]{6})$/.exec(name ?? '')?.[1]?.toUpperCase() ?? null;

export type TagOnModule = { uid: string | null; text: string | null };

type Handlers = {
  /** Every measurement: the page's ("MESSEN") and the module's button's. */
  onMeasurement: (measurement: RawMeasurement) => void;
  /** A tag was laid on the module (null: taken off). */
  onTag: (tag: TagOnModule | null) => void;
};

/**
 * The measuring module of the page: connect (the browser's chooser), its
 * state, the live value and the tag on it, and measuring.
 */
export const useModule = ({ onMeasurement, onTag }: Handlers) => {
  const [state, setState] = useState<ModuleState>(INITIAL);
  // The newest state and handlers for the module's events (they come outside render).
  const stateRef = useRef(state);
  const onMeasurementRef = useRef(onMeasurement);
  const onTagRef = useRef(onTag);
  useLayoutEffect(() => {
    stateRef.current = state;
    onMeasurementRef.current = onMeasurement;
    onTagRef.current = onTag;
  });
  const measureTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Legacy firmware: the live values of the running average window. */
  const liveWindow = useRef<LiveSample[] | null>(null);

  const finishMeasuring = useCallback((notice: ModuleNotice | null) => {
    if (measureTimer.current) {
      clearTimeout(measureTimer.current);
      measureTimer.current = null;
    }
    liveWindow.current = null;
    setState((s) => ({ ...s, measuring: false, notice: notice ?? s.notice }));
  }, []);

  const handleMessage = useCallback(
    (message: ModuleMessage) => {
      switch (message.kind) {
        case 'status':
          setState((s) => ({
            ...s,
            info: {
              dev: message.dev ?? s.info.dev ?? devOfName(s.name),
              firmware: message.firmware ?? s.info.firmware,
              batteryMv: message.batteryMv ?? s.info.batteryMv,
              usb: message.usb,
              nfcReady: message.nfcReady,
              v1: message.v1 || s.info.v1 === true,
            },
          }));
          break;
        case 'tag': {
          // Both empty: the tag was taken off.
          const tag = message.uid || message.text ? { uid: message.uid, text: message.text } : null;
          setState((s) => ({
            ...s,
            info: { ...s.info, dev: message.dev ?? s.info.dev, v1: message.v1 || s.info.v1 === true },
            tag,
          }));
          onTagRef.current(tag);
          break;
        }
        case 'live':
          liveWindow.current?.push({ r: message.r, status: message.status });
          setState((s) => ({
            ...s,
            live: { r: message.r, status: message.status },
            info: {
              ...s.info,
              dev: message.dev ?? s.info.dev ?? devOfName(s.name),
              batteryMv: message.batteryMv ?? s.info.batteryMv,
              v1: s.info.v1 === true || message.v1,
            },
          }));
          break;
        case 'measurement': {
          const s = stateRef.current;
          // The tag text was left out (240 bytes): the tag event's.
          const tagText = message.text ?? (message.textCut ? (s.tag?.text ?? null) : null);
          finishMeasuring(null);
          onMeasurementRef.current({
            r: message.r,
            status: message.status,
            trigger: message.trigger,
            time: isoSeconds(new Date()),
            dev: message.dev ?? s.info.dev ?? devOfName(s.name),
            firmware: s.info.firmware,
            seq: message.seq,
            adcMv: message.adcMv,
            range: message.range,
            samples: message.samples,
            batteryMv: message.batteryMv ?? s.info.batteryMv,
            tagUid: message.uid,
            tagText,
            averagedByPage: false,
          });
          break;
        }
        case 'answer':
          if (message.command === 'messen' && !message.ok) {
            finishMeasuring({ key: 'ms_module_said', values: { message: message.message ?? '' } });
          }
          break;
        default:
          break;
      }
    },
    [finishMeasuring],
  );

  const handleMessageRef = useRef(handleMessage);
  /** The QR code's module ID while connecting to it - checked against the module's "dev". */
  const expectedModule = useRef<string | null>(null);
  const [module] = useState(
    () =>
      new BleModule({
        onMessage: (message) => handleMessageRef.current(message),
        onState: (connection, name) =>
          setState((s) => {
            const lost = connection !== 'verbunden';
            return {
              ...s,
              connection,
              name: name ?? s.name,
              // A new connection asks again what it is; a lost one has no live value.
              info: connection === 'getrennt' ? EMPTY_INFO : s.info,
              live: lost ? null : s.live,
              tag: lost ? null : s.tag,
              measuring: lost ? false : s.measuring,
              problem: connection === 'verbunden' ? null : s.problem,
            };
          }),
        onCutMessage: () => setState((s) => ({ ...s, cutMessages: s.cutMessages + 1 })),
      }),
  );
  useLayoutEffect(() => {
    handleMessageRef.current = (message) => {
      // Display modules share one name: the chooser offers every one of
      // them, the first message with the ID tells whether it is the QR code's.
      const dev = 'dev' in message ? message.dev?.toUpperCase() : null;
      const expected = expectedModule.current;
      if (expected && dev && dev !== expected) {
        expectedModule.current = null;
        module.disconnect();
        setState((s) => ({ ...s, problem: { kind: 'falsches_modul', message: dev } }));
        return;
      }
      handleMessage(message);
    };
  });
  useEffect(
    () => () => {
      if (measureTimer.current) {
        clearTimeout(measureTimer.current);
      }
      module.disconnect();
    },
    [module],
  );

  /**
   * The browser's chooser - `everyDevice`: every Bluetooth device, not only
   * the modules; `moduleId`: only that module (the QR code's).
   */
  const choose = useCallback(
    async (everyDevice = false, moduleId: string | null = null) => {
      setState((s) => ({ ...s, notice: null, problem: null }));
      expectedModule.current = moduleId?.toUpperCase() ?? null;
      try {
        await module.choose(everyDevice, moduleId);
      } catch (error) {
        const problem =
          error instanceof BleConnectError
            ? { kind: error.problem, message: error.message }
            : { kind: 'unbekannt' as const, message: String((error as Error)?.message ?? error) };
        setState((s) => ({ ...s, problem }));
      }
    },
    [module],
  );

  const disconnect = useCallback(() => module.disconnect(), [module]);

  /** Legacy firmware: the mean of the live values over 1.5 s. */
  const averageWindow = useCallback(() => {
    liveWindow.current = [];
    measureTimer.current = setTimeout(() => {
      const samples = liveWindow.current ?? [];
      const s = stateRef.current;
      const result = averageLive(samples);
      finishMeasuring(null);
      if (result.kind === 'too_few') {
        setState((st) => ({ ...st, notice: { key: 'ms_average_too_few' } }));
        return;
      }
      if (result.kind === 'unsteady') {
        setState((st) => ({
          ...st,
          notice: { key: 'ms_average_unsteady', values: { spread: result.spreadPercent.toFixed(1) } },
        }));
        return;
      }
      onMeasurementRef.current({
        r: result.kind === 'ok' ? result.r : null,
        status: result.kind === 'ok' ? 'ok' : result.status,
        trigger: 'app',
        time: isoSeconds(new Date()),
        dev: s.info.dev ?? devOfName(s.name),
        firmware: s.info.firmware,
        seq: null,
        adcMv: null,
        range: null,
        samples: result.samples,
        batteryMv: s.info.batteryMv,
        tagUid: s.tag?.uid ?? null,
        tagText: s.tag?.text ?? null,
        averagedByPage: true,
      });
    }, AVERAGE_WINDOW_MS);
  }, [finishMeasuring]);

  /** "MESSEN": the module measures (firmware 2.x), else the page averages the live values. */
  const measure = useCallback(async () => {
    if (!module.connected || stateRef.current.measuring) {
      return;
    }
    setState((s) => ({ ...s, measuring: true, notice: null }));
    if (stateRef.current.info.v1 === false) {
      averageWindow();
      return;
    }
    measureTimer.current = setTimeout(() => finishMeasuring({ key: 'ms_measure_timeout' }), MEASURE_TIMEOUT_MS);
    try {
      await module.send('messen');
    } catch (error) {
      finishMeasuring({ key: 'ms_send_failed', values: { message: String((error as Error)?.message ?? error) } });
    }
  }, [averageWindow, finishMeasuring, module]);

  const clearNotice = useCallback(() => setState((s) => ({ ...s, notice: null })), []);

  return { state, choose, disconnect, measure, clearNotice };
};
