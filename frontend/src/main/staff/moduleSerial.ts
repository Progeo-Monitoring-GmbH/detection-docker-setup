/// <reference types="w3c-web-serial" />
/**
 * The display module's console over Web Serial, after flashing: send the
 * line "config {...}" and read the module's answer (firmware src/main.cpp
 * config_command). The module answers with one JSON line:
 *   {"v":1,"evt":"antwort","dev":"567BD8","cmd":"config","ok":true,"msg":"","fw":"2.3.0",
 *    "state":{"server":"...","token":true,"wlan":["..."],"cfg":{"name":"...","version":3},"mode":"werk"}}
 */

export const CONSOLE_BAUD = 115200;
/** The module's USB buffer takes 2 KB; small chunks keep the host from outrunning it. */
const WRITE_CHUNK = 64;
const WRITE_PAUSE_MS = 4;

export type ConfigState = {
  server: string;
  token: boolean;
  wlan: string[];
  cfg: { name: string; version: number };
  mode: string;
};

export type ConfigAnswer = { dev: string; ok: boolean; msg: string; fw: string; state: ConfigState };

export class ConsoleTimeout extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A config answer of the module, or null for any other line (boot log, measurements). */
export const parseConfigAnswer = (line: string): ConfigAnswer | null => {
  const start = line.indexOf('{');
  if (start < 0) {
    return null;
  }
  try {
    const data = JSON.parse(line.slice(start)) as Record<string, unknown>;
    if (data.evt !== 'antwort' || data.cmd !== 'config' || typeof data.ok !== 'boolean') {
      return null;
    }
    return data as unknown as ConfigAnswer;
  } catch {
    return null;
  }
};

type Waiter = { match: (line: string) => boolean; resolve: (line: string) => void };

export class ModuleConsole {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private partial = '';
  private waiters: Waiter[] = [];
  private closed = false;
  private reading: Promise<void> | null = null;

  constructor(private readonly port: SerialPort) {}

  /** Opens the port at the console's baud rate without resetting the chip. */
  async open() {
    await this.port.open({ baudRate: CONSOLE_BAUD });
    // USB-Serial/JTAG: RTS without DTR resets the chip, DTR without RTS holds it in download mode on a
    // reset - so drop RTS first, then DTR (idle, as after esptool's hard reset).
    await this.port.setSignals({ requestToSend: false });
    await this.port.setSignals({ dataTerminalReady: false });
    this.reading = this.readLoop();
  }

  private async readLoop() {
    const decoder = new TextDecoder();
    while (!this.closed && this.port.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) {
            break;
          }
          this.push(decoder.decode(value, { stream: true }));
        }
      } catch {
        // A break or the device lost: closed below or read again.
      } finally {
        this.reader.releaseLock();
        this.reader = null;
      }
    }
  }

  private push(text: string) {
    const parts = (this.partial + text).split('\n');
    this.partial = parts.pop() ?? '';
    for (const raw of parts) {
      const line = raw.replace(/\r$/, '');
      const waiter = this.waiters.find((entry) => entry.match(line));
      if (waiter) {
        this.waiters = this.waiters.filter((entry) => entry !== waiter);
        waiter.resolve(line);
      }
    }
  }

  /** The next line `match` accepts (lines before it are skipped). */
  waitFor(match: (line: string) => boolean, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { match, resolve: () => undefined };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((entry) => entry !== waiter);
        reject(new ConsoleTimeout(`no answer within ${timeoutMs} ms`));
      }, timeoutMs);
      waiter.resolve = (line) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.waiters.push(waiter);
    });
  }

  async send(line: string) {
    const writable = this.port.writable;
    if (!writable) {
      throw new Error('port not writable');
    }
    const bytes = new TextEncoder().encode(`${line}\n`);
    const writer = writable.getWriter();
    try {
      for (let offset = 0; offset < bytes.length; offset += WRITE_CHUNK) {
        await writer.write(bytes.slice(offset, offset + WRITE_CHUNK));
        await sleep(WRITE_PAUSE_MS);
      }
    } finally {
      writer.releaseLock();
    }
  }

  /**
   * Sends `line` and waits for the config answer. Before the module has
   * booted nothing answers: with `repeatMs` the line is sent again until an
   * answer comes or `timeoutMs` is over (only for "config?" - it changes nothing).
   */
  async configCommand(line: string, timeoutMs: number, repeatMs?: number): Promise<ConfigAnswer> {
    const answer = this.waitFor((text) => parseConfigAnswer(text) !== null, timeoutMs);
    let answered = false;
    void answer.then(
      () => (answered = true),
      () => (answered = true),
    );
    await this.send(line);
    if (repeatMs) {
      void (async () => {
        while (!answered && !this.closed) {
          await sleep(repeatMs);
          if (!answered && !this.closed) {
            await this.send(line).catch(() => undefined);
          }
        }
      })();
    }
    return parseConfigAnswer(await answer)!;
  }

  async close() {
    this.closed = true;
    try {
      await this.reader?.cancel();
    } catch {
      // already gone
    }
    await this.reading?.catch(() => undefined);
    try {
      await this.port.close();
    } catch {
      // already closed or lost
    }
  }
}

/**
 * The port again after the module's reset: the same object if the browser
 * kept it, else the port it lists again with the same USB IDs (USB-Serial/
 * JTAG may enumerate anew). null within `timeoutMs`: the user picks it again.
 */
export const findPortAgain = async (old: SerialPort, timeoutMs: number): Promise<SerialPort | null> => {
  const { usbVendorId, usbProductId } = old.getInfo();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ports = await navigator.serial.getPorts();
    if (ports.includes(old)) {
      return old;
    }
    const same = ports.filter((port) => {
      const info = port.getInfo();
      return info.usbVendorId === usbVendorId && info.usbProductId === usbProductId;
    });
    if (same.length === 1) {
      return same[0];
    }
    await sleep(500);
  }
  return null;
};
