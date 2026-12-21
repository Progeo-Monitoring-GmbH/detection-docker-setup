/// <reference types="w3c-web-serial" />
/**
 * Flashing a display measuring module (ESP32-S3) from the browser with
 * esptool-js - loaded only when the dialog connects (dynamic import), so the
 * rest of the portal never carries it.
 *
 * connectChip: the ROM bootloader (esptool's reset into download mode, also
 * over the ESP32-S3's own USB-Serial/JTAG), chip check, MAC -> module ID.
 * writeImages: the bundle's images unchanged at their addresses (flash
 * mode/frequency/size "keep": they are in the images' headers), then a hard
 * reset (our own - see hardReset) and the port released - the module boots
 * the new firmware.
 */
import type { ESPLoader, Transport } from 'esptool-js';
import type { FlashSegment } from './firmwareBundle';

/** Espressif's USB vendor ID (USB-Serial/JTAG of the ESP32-S3). */
export const ESPRESSIF_USB_VENDOR = 0x303a;
const EXPECTED_CHIP = 'ESP32-S3';
const FLASH_BAUD = 921600;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class WrongChipError extends Error {
  constructor(readonly chip: string) {
    super(`chip ${chip}, expected ${EXPECTED_CHIP}`);
  }
}

export type ChipConnection = {
  transport: Transport;
  loader: ESPLoader;
  chip: string;
  mac: string;
  moduleId: string;
};

/**
 * "aa:bb:cc:56:7b:d8" -> "567BD8": the firmware's module ID, the last 3
 * bytes of the base MAC (ESP_MAC_WIFI_STA, ble.cpp) - what esptool reads.
 */
const moduleIdFromMac = (mac: string): string | null => {
  const bytes = mac.split(/[:-]/);
  if (bytes.length !== 6 || !bytes.every((byte) => /^[0-9a-fA-F]{2}$/.test(byte))) {
    return null;
  }
  return bytes.slice(3).join('').toUpperCase();
};

/** One line of esptool's log for the dialog's details (never a secret: esptool sees none). */
type FlashLog = (line: string) => void;

export const connectChip = async (port: SerialPort, log: FlashLog): Promise<ChipConnection> => {
  const { ESPLoader, Transport } = await import('esptool-js');
  const transport = new Transport(port, false);
  const terminal = {
    clean: () => undefined,
    writeLine: (data: string) => log(data),
    write: (data: string) => log(data),
  };
  const loader = new ESPLoader({ transport, baudrate: FLASH_BAUD, romBaudrate: 115200, terminal });
  try {
    await loader.main();
    const chip = loader.chip.CHIP_NAME;
    if (chip !== EXPECTED_CHIP) {
      throw new WrongChipError(chip);
    }
    const mac = await loader.chip.readMac(loader);
    const moduleId = moduleIdFromMac(mac);
    if (!moduleId) {
      throw new Error(`MAC ${mac} not readable`);
    }
    return { transport, loader, chip, mac, moduleId };
  } catch (error) {
    await transport.disconnect().catch(() => undefined);
    throw error;
  }
};

/** Writes the images (progress 0..1), resets the chip and closes the port. */
export const writeImages = async (
  connection: ChipConnection,
  segments: FlashSegment[],
  onProgress: (fraction: number) => void,
) => {
  const total = segments.reduce((sum, segment) => sum + segment.data.length, 0);
  const before = segments.map((_, index) => segments.slice(0, index).reduce((sum, s) => sum + s.data.length, 0));
  await connection.loader.writeFlash({
    fileArray: segments.map((segment) => ({ data: segment.data, address: segment.address })),
    flashMode: 'keep',
    flashFreq: 'keep',
    flashSize: 'keep',
    eraseAll: false,
    compress: true,
    reportProgress: (fileIndex, written, size) => {
      const share = size > 0 ? (written / size) * segments[fileIndex].data.length : 0;
      onProgress(Math.min(1, (before[fileIndex] + share) / total));
    },
  });
  await hardReset(connection.transport);
  // The chip may re-enumerate on the reset: then the port is already gone.
  await connection.transport.disconnect().catch(() => undefined);
};

/**
 * Reset into the new firmware, as esptool.py's HardReset: EN low (RTS), then
 * released, with IO0 high (DTR off) - the chip boots the app, not the ROM
 * loader. Not loader.after('hard_reset'): esptool-js 0.7.1 only releases RTS
 * there and never pulls it, so nothing reset - the module stayed in the flash
 * stub and never answered "config?" ("did not report after the restart").
 * setRTS sends DTR along (usbser.sys on Windows only passes both together);
 * the pauses give the USB-Serial/JTAG time between the transitions.
 */
export const hardReset = async (transport: Pick<Transport, 'setDTR' | 'setRTS'>) => {
  await transport.setDTR(false);
  await transport.setRTS(true);
  await sleep(200);
  await transport.setRTS(false);
  await sleep(200);
};

/** Releases the port without flashing (dialog closed, flash refused). */
export const releaseChip = async (connection: ChipConnection | null) => {
  await connection?.transport.disconnect().catch(() => undefined);
};
