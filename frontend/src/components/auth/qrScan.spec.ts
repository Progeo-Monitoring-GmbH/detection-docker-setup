// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQrDecoder, qrLoginPath } from './qrScan';

describe('qrLoginPath', () => {
  it('takes the personal and the module login codes, whatever the host', () => {
    expect(qrLoginPath('https://portal.progeo.com/login/qr/#tok_1')).toBe('/login/qr/#tok_1');
    expect(qrLoginPath(' https://other.progeo.com/manusensor/qr/#mod_2 \n')).toBe('/manusensor/qr/#mod_2');
    expect(qrLoginPath('/login/qr#tok_3')).toBe('/login/qr/#tok_3');
  });

  it('ignores every other code', () => {
    expect(qrLoginPath('https://portal.progeo.com/login/qr/')).toBeNull();
    expect(qrLoginPath('https://portal.progeo.com/login/qr/#')).toBeNull();
    expect(qrLoginPath('https://portal.progeo.com/location/1/status#tok')).toBeNull();
    expect(qrLoginPath('javascript:alert(1)//login/qr/#tok')).toBeNull();
    expect(qrLoginPath('WIFI:S:progeo;T:WPA;P:secret;;')).toBeNull();
    expect(qrLoginPath('just text')).toBeNull();
  });
});

describe('createQrDecoder', () => {
  afterEach(() => {
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  });

  it("uses the browser's BarcodeDetector where it reads QR codes", async () => {
    const detect = vi.fn().mockResolvedValue([{ rawValue: 'https://portal.progeo.com/login/qr/#tok' }]);
    const Detector = vi.fn(function Detector(this: object) {
      Object.assign(this, { detect });
    });
    Object.assign(Detector, { getSupportedFormats: () => Promise.resolve(['ean_13', 'qr_code']) });
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = Detector;

    const decode = await createQrDecoder();
    const video = document.createElement('video');

    await expect(decode(video)).resolves.toBe('https://portal.progeo.com/login/qr/#tok');
    expect(Detector).toHaveBeenCalledWith({ formats: ['qr_code'] });
    expect(detect).toHaveBeenCalledWith(video);
  });

  it('falls back to jsQR without one - nothing to read before the video runs', async () => {
    // jsdom has no canvas.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const decode = await createQrDecoder();

    await expect(decode(document.createElement('video'))).resolves.toBeNull();
  });
});
