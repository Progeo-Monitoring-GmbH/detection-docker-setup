/**
 * The connection to the measuring module through Web Bluetooth (Chrome and
 * Edge on Windows, macOS, Linux, ChromeOS and Android - not Firefox, not
 * Safari / iOS; only on HTTPS or localhost). The protocol: moduleProtocol.ts.
 *
 * The browser shows its own chooser (requestDevice) - it can't be opened
 * without a click. A connection that drops is tried again (1, 2, 5, then
 * every 10 s) until the user disconnects.
 */
import {
  MessageAssembler,
  type ModuleCommand,
  type ModuleMessage,
  DISPLAY_NAME_PREFIX,
  NAME_PREFIX,
  NUS_RX,
  NUS_SERVICE,
  NUS_TX,
  parseModuleMessage,
} from './moduleProtocol';

// The Web Bluetooth types the page uses (TypeScript's DOM lib has none).
type Characteristic = EventTarget & {
  value?: DataView;
  startNotifications(): Promise<Characteristic>;
  writeValueWithResponse?(data: BufferSource): Promise<void>;
  writeValue(data: BufferSource): Promise<void>;
};
type Service = { getCharacteristic(uuid: string): Promise<Characteristic> };
type GattServer = {
  connected: boolean;
  connect(): Promise<GattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<Service>;
};
export type BleDevice = EventTarget & { id: string; name?: string; gatt?: GattServer };
type RequestOptions =
  | { filters: { name?: string; namePrefix?: string; services?: string[] }[]; optionalServices: string[] }
  | { acceptAllDevices: true; optionalServices: string[] };
type Bluetooth = { requestDevice(options: RequestOptions): Promise<BleDevice> };

const bluetooth = () => (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth;

export type Support = 'ok' | 'kein_https' | 'kein_browser' | 'ios';

/** iPhone/iPad: every browser there runs on Apple's WebKit, which has no Web Bluetooth (Chrome too). */
const isIos = () =>
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    // iPadOS asks for the desktop site and calls itself a Mac.
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/** Whether this page can reach a module at all. */
export const bluetoothSupport = (): Support => {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return 'kein_https';
  }
  if (bluetooth()) {
    return 'ok';
  }
  return isIos() ? 'ios' : 'kein_browser';
};

export type ConnectionState = 'getrennt' | 'verbinde' | 'verbunden' | 'verloren';

export type BleListener = {
  onMessage: (message: ModuleMessage) => void;
  onState: (state: ConnectionState, name: string | null) => void;
  /** A message was cut off (the link's MTU is too small for the module's JSON). */
  onCutMessage?: () => void;
};

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000];
/** The app asks for the status 300 ms after connecting - the firmware sends it itself too. */
const STATUS_DELAY_MS = 300;

/**
 * Why connecting failed, for the page's hint:
 * - abgebrochen: the chooser was closed without a module - also when none
 *   showed up (e.g. it is still connected to the manuSensor app: a module
 *   takes one connection and doesn't advertise while it has one)
 * - kein_adapter: Bluetooth is off or the device has none
 * - gesperrt: the browser may not use Bluetooth (site setting, Android's
 *   "Nearby devices" / location permission of Chrome)
 * - belegt: found, but the connection failed (busy with another device, out of range)
 * - kein_modul: the chosen device has no measuring service
 */
export type ConnectProblem =
  | 'abgebrochen'
  | 'kein_adapter'
  | 'gesperrt'
  | 'belegt'
  | 'kein_modul'
  /** Connected, but its ID ("dev") isn't the QR code's (display modules share one name). */
  | 'falsches_modul'
  | 'unbekannt';

export class BleConnectError extends Error {
  constructor(
    readonly problem: ConnectProblem,
    readonly cause: unknown,
  ) {
    super(String((cause as Error)?.message ?? cause));
    this.name = 'BleConnectError';
  }
}

const errorName = (error: unknown) => (error as { name?: string })?.name ?? '';
const errorText = (error: unknown) => String((error as Error)?.message ?? error);

/** A failed requestDevice() (the chooser). */
const chooserProblem = (error: unknown): ConnectProblem => {
  const name = errorName(error);
  if (name === 'NotFoundError') {
    return /adapter/i.test(errorText(error)) ? 'kein_adapter' : 'abgebrochen';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'gesperrt';
  }
  return 'unbekannt';
};

/** A failed connection to the chosen device. */
const connectionProblem = (error: unknown): ConnectProblem => {
  const name = errorName(error);
  if (name === 'NotFoundError') {
    // "No Services matching UUID ... found in Device."
    return 'kein_modul';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'gesperrt';
  }
  // NetworkError: "Connection failed for unknown reason", "GATT Server is disconnected", ...
  return 'belegt';
};

export class BleModule {
  private device: BleDevice | null = null;
  private rx: Characteristic | null = null;
  private tx: Characteristic | null = null;
  private assembler = new MessageAssembler();
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  /** Writes one after the other - GATT takes one operation at a time. */
  private writes: Promise<void> = Promise.resolve();
  private wanted = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly listener: BleListener) {}

  get name() {
    return this.device?.name ?? null;
  }

  get connected() {
    return Boolean(this.device?.gatt?.connected && this.rx);
  }

  /**
   * Opens the browser's chooser (needs a click) and connects to the chosen
   * module - BleConnectError if not. `everyDevice`: the chooser lists every
   * Bluetooth device, not only those named XIAO-R-... (for a phone that
   * doesn't see the name, which the module sends in its scan response).
   * `moduleId`: only that module (XIAO-R-<ID> - the one of the QR code); a
   * display module is named without its ID, so all of them are offered (the
   * page checks the ID of the connected one).
   */
  async choose(everyDevice = false, moduleId: string | null = null) {
    const api = bluetooth();
    if (!api) {
      throw new BleConnectError('kein_adapter', new Error('Web Bluetooth not available'));
    }
    let device: BleDevice;
    try {
      device = await api.requestDevice(
        everyDevice
          ? { acceptAllDevices: true, optionalServices: [NUS_SERVICE] }
          : {
              // The name is in the scan response; the service is listed for
              // modules that advertise it.
              filters: moduleId
                ? [{ name: `${NAME_PREFIX}${moduleId}` }, { namePrefix: DISPLAY_NAME_PREFIX }]
                : [{ namePrefix: NAME_PREFIX }, { namePrefix: DISPLAY_NAME_PREFIX }, { services: [NUS_SERVICE] }],
              optionalServices: [NUS_SERVICE],
            },
      );
    } catch (error) {
      throw new BleConnectError(chooserProblem(error), error);
    }
    this.release();
    this.device = device;
    device.addEventListener('gattserverdisconnected', this.handleDisconnect);
    this.wanted = true;
    this.attempt = 0;
    await this.connect();
  }

  /** Ends the connection on purpose - no reconnect. */
  disconnect() {
    this.wanted = false;
    this.clearTimer();
    const device = this.device;
    this.release();
    device?.gatt?.disconnect();
    this.listener.onState('getrennt', null);
  }

  async send(command: ModuleCommand) {
    const rx = this.rx;
    if (!rx || !this.connected) {
      throw new Error('not connected');
    }
    const data = this.encoder.encode(command);
    const write = this.writes.then(() =>
      rx.writeValueWithResponse ? rx.writeValueWithResponse(data) : rx.writeValue(data),
    );
    // A failed write doesn't block the next one.
    this.writes = write.catch(() => undefined);
    return write;
  }

  private async connect() {
    const device = this.device;
    if (!device?.gatt) {
      return;
    }
    this.listener.onState('verbinde', device.name ?? null);
    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(NUS_SERVICE);
      const [rx, tx] = await Promise.all([service.getCharacteristic(NUS_RX), service.getCharacteristic(NUS_TX)]);
      if (this.device !== device || !this.wanted) {
        return;
      }
      this.tx?.removeEventListener('characteristicvaluechanged', this.handleNotification);
      this.rx = rx;
      this.tx = tx;
      this.assembler = new MessageAssembler();
      tx.addEventListener('characteristicvaluechanged', this.handleNotification);
      await tx.startNotifications();
      this.attempt = 0;
      this.listener.onState('verbunden', device.name ?? null);
      this.timer = setTimeout(() => {
        this.send('status').catch(() => undefined);
      }, STATUS_DELAY_MS);
    } catch (error) {
      if (this.device !== device || !this.wanted) {
        return;
      }
      this.rx = null;
      const problem = connectionProblem(error);
      if (problem === 'kein_modul') {
        // Not a measuring module - trying again won't change that.
        this.disconnect();
        throw new BleConnectError(problem, error);
      }
      this.scheduleReconnect();
      if (this.attempt === 1) {
        // The first try failed: tell the caller (later tries only change the
        // state - a busy module connects once it is free).
        throw new BleConnectError(problem, error);
      }
    }
  }

  private scheduleReconnect() {
    this.clearTimer();
    this.listener.onState('verloren', this.name);
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)];
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.connect().catch(() => undefined);
    }, delay);
  }

  private handleDisconnect = () => {
    this.rx = null;
    if (this.wanted) {
      this.scheduleReconnect();
    } else {
      this.listener.onState('getrennt', null);
    }
  };

  private handleNotification = (event: Event) => {
    const value = (event.target as Characteristic).value;
    if (!value) {
      return;
    }
    const before = this.assembler.dropped;
    const chunk = this.decoder.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    for (const text of this.assembler.push(chunk)) {
      const message = parseModuleMessage(text);
      if (message) {
        this.listener.onMessage(message);
      }
    }
    if (this.assembler.dropped > before) {
      this.listener.onCutMessage?.();
    }
  };

  private clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private release() {
    this.clearTimer();
    this.tx?.removeEventListener('characteristicvaluechanged', this.handleNotification);
    this.device?.removeEventListener('gattserverdisconnected', this.handleDisconnect);
    this.device = null;
    this.rx = null;
    this.tx = null;
  }
}
