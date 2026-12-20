import useIsMobile from '../ui/useIsMobile';

/**
 * The pages a login QR code opens (QrLogin, ModuleQrLogin): <page>#<token>.
 * The scanner (main/QrScanLogin.tsx) goes there with the token - the page
 * redeems it as if the phone's own camera app had opened the code.
 */
const LOGIN_PAGES = ['/login/qr/', '/manusensor/qr/'];

/**
 * The in-app path of a scanned login QR code ("/login/qr/#<token>"), null for
 * any other code. The code's host is not checked: the token only ever goes to
 * this portal's own backend - a code of another installation (or a forged
 * one) is just refused there as invalid.
 */
export const qrLoginPath = (text: string): string | null => {
  let url: URL;
  try {
    url = new URL(text.trim(), window.location.origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }
  const page = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  const token = url.hash.replace(/^#/, '');
  return LOGIN_PAGES.includes(page) && token ? `${page}#${token}` : null;
};

/** Reads the QR code in the video's current frame: its text, or null. */
export type QrDecode = (video: HTMLVideoElement) => Promise<string | null>;

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type DetectorClass = {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
};

// jsQR is fast enough on this size - a full-HD frame took ~10x as long.
const MAX_SIDE = 640;

/**
 * The browser's own BarcodeDetector (Chrome on Android) where it reads QR
 * codes, else jsQR (Safari on iPhone has none) - loaded only then.
 */
export const createQrDecoder = async (): Promise<QrDecode> => {
  const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Native) {
    try {
      const formats = (await Native.getSupportedFormats?.()) ?? ['qr_code'];
      if (formats.includes('qr_code')) {
        const detector = new Native({ formats: ['qr_code'] });
        return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
      }
    } catch {
      // No usable detector - jsQR below.
    }
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return async (video) => {
    const { videoWidth, videoHeight } = video;
    if (!context || !videoWidth || !videoHeight) {
      return null;
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(videoWidth, videoHeight));
    canvas.width = Math.round(videoWidth * scale);
    canvas.height = Math.round(videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
};

/**
 * Whether the login page offers scanning a QR code: a touch device (phone,
 * tablet) whose browser may use a camera - getUserMedia exists only on https
 * (and localhost).
 */
export const useCanScanQr = () => {
  const touch = useIsMobile('(pointer: coarse)');
  return touch && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
};
