import { useCallback, useEffect, useRef, useState } from 'react';
import { BleModule, type ConnectionState, isChooserCancelled } from './bleModule';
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
  const stateRef = useRef(state);
  stateRef.current = state;
  const onMeasurementRef = useRef(onMeasurement);
  onMeasurementRef.current = onMeasurement;
  const onTagRef = useRef(onTag);
  onTagRef.current = onTag;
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
  handleMessageRef.current = handleMessage;
  const moduleRef = useRef<BleModule | null>(null);
  if (!moduleRef.current) {
    moduleRef.current = new BleModule({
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
          };
        }),
      onCutMessage: () => setState((s) => ({ ...s, cutMessages: s.cutMessages + 1 })),
    });
  }
  useEffect(
    () => () => {
      if (measureTimer.current) {
        clearTimeout(measureTimer.current);
      }
      moduleRef.current?.disconnect();
    },
    [],
  );

  const choose = useCallback(async () => {
    setState((s) => ({ ...s, notice: null }));
    try {
      await moduleRef.current?.choose();
    } catch (error) {
      if (!isChooserCancelled(error)) {
        setState((s) => ({
          ...s,
          notice: { key: 'ms_connect_failed', values: { message: String((error as Error)?.message ?? error) } },
        }));
      }
    }
  }, []);

  const disconnect = useCallback(() => moduleRef.current?.disconnect(), []);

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
    const module = moduleRef.current;
    if (!module?.connected || stateRef.current.measuring) {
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
  }, [averageWindow, finishMeasuring]);

  const clearNotice = useCallback(() => setState((s) => ({ ...s, notice: null })), []);

  return { state, choose, disconnect, measure, clearNotice };
};
