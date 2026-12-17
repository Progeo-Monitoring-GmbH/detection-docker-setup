/// <reference types="w3c-web-serial" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleTimeout, ModuleConsole, parseConfigAnswer } from './moduleSerial';

const ANSWER =
  '{"v":1,"evt":"antwort","dev":"567BD8","cmd":"config","ok":true,"msg":"","fw":"2.3.0",' +
  '"state":{"server":"https://x/","token":true,"wlan":["Büro"],"cfg":{"name":"Werk","version":3},"mode":"werk"}}';

/** A Web Serial port: what the page writes is collected, `emit` is what the module prints. */
const fakePort = () => {
  let emitter: ReadableStreamDefaultController<Uint8Array>;
  const written: string[] = [];
  const decoder = new TextDecoder();
  const port = {
    readable: new ReadableStream<Uint8Array>({ start: (controller) => void (emitter = controller) }),
    writable: new WritableStream<Uint8Array>({ write: (chunk) => void written.push(decoder.decode(chunk)) }),
    open: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    setSignals: vi.fn(async () => undefined),
  };
  return {
    port: port as unknown as SerialPort,
    raw: port,
    emit: (text: string) => emitter.enqueue(new TextEncoder().encode(text)),
    lines: () => written.join('').split('\n').filter(Boolean),
  };
};

describe('parseConfigAnswer', () => {
  it('reads the config answer and ignores other lines', () => {
    expect(parseConfigAnswer(ANSWER)?.state.cfg.version).toBe(3);
    expect(parseConfigAnswer(`[123] ${ANSWER}`)?.fw).toBe('2.3.0');
    expect(parseConfigAnswer('Bereit. Modus werk')).toBeNull();
    expect(parseConfigAnswer('{"evt":"antwort","cmd":"cal","ok":true}')).toBeNull();
    expect(parseConfigAnswer('{broken')).toBeNull();
  });
});

describe('ModuleConsole', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens without a reset and returns the answer across split chunks', async () => {
    const { port, raw, emit, lines } = fakePort();
    const console = new ModuleConsole(port);
    await console.open();
    expect(raw.setSignals).toHaveBeenNthCalledWith(1, { requestToSend: false });
    expect(raw.setSignals).toHaveBeenNthCalledWith(2, { dataTerminalReady: false });
    const answer = console.configCommand('config {"v":1}', 1000);
    await vi.waitFor(() => expect(lines()).toEqual(['config {"v":1}']));
    emit('boot log\r\n');
    emit(ANSWER.slice(0, 40));
    emit(`${ANSWER.slice(40)}\r\n`);
    expect((await answer).state.wlan).toEqual(['Büro']);
    await console.close();
    expect(raw.close).toHaveBeenCalled();
  });

  it('repeats "config?" until the module has booted', async () => {
    const { port, emit, lines } = fakePort();
    const console = new ModuleConsole(port);
    await console.open();
    const answer = console.configCommand('config?', 2000, 50);
    await vi.waitFor(() => expect(lines().length).toBeGreaterThanOrEqual(3));
    emit(`${ANSWER}\n`);
    await answer;
    const sent = lines().length;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(lines().length).toBe(sent);
    expect(new Set(lines())).toEqual(new Set(['config?']));
    await console.close();
  });

  it('gives up after the timeout', async () => {
    const { port } = fakePort();
    const console = new ModuleConsole(port);
    await console.open();
    await expect(console.configCommand('config {}', 50)).rejects.toBeInstanceOf(ConsoleTimeout);
    await console.close();
  });
});
