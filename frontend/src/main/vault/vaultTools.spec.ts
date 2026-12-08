import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCopied, CLIPBOARD_SECONDS, copySecret } from './clipboard';
import { hostOf, hostsAbove, hostsOf, isFor, isWebAddress } from './hosts';
import {
  CHARACTER_SETS,
  GENERATOR_DEFAULT,
  generatePassword,
  masterPasswordProblem,
  randomBelow,
  strengthOf,
} from './passwords';
import { parseTotp, totpCode } from './totp';

/** The small tools around the vault: hosts, new passwords, one-time codes, the clipboard. */

describe('hosts', () => {
  it('reads the host as the browser does', () => {
    expect(hostOf('https://Portal.Example.com:8443/login?x=1')).toBe(
      'portal.example.com',
    );
    expect(hostOf('portal.example.com/login')).toBe('portal.example.com');
    expect(hostOf('https://bücher.example/')).toBe('xn--bcher-kva.example');
    expect(hostOf('example.com.')).toBe('example.com');
    expect(hostOf('   ')).toBe('');
    expect(hostOf('http://')).toBe('');
  });

  it('offers an item on its host and below it - never above or beside', () => {
    expect(hostsAbove('login.portal.example.com')).toEqual([
      'login.portal.example.com',
      'portal.example.com',
      'example.com',
    ]);
    expect(isFor(['https://example.com'], 'https://login.example.com/')).toBe(
      true,
    );
    expect(isFor(['https://login.example.com'], 'https://example.com/')).toBe(
      false,
    );
    expect(
      isFor(['https://login.example.com'], 'https://other.example.com/'),
    ).toBe(false);
    // Not by a shared ending: example.com is not evil-example.com.
    expect(isFor(['https://example.com'], 'https://evil-example.com/')).toBe(
      false,
    );
    expect(
      isFor(['https://example.com'], 'https://example.com.evil.net/'),
    ).toBe(false);
    // Never a whole top-level domain.
    expect(hostsAbove('example.com')).toEqual(['example.com']);
    expect(isFor(['https://com'], 'https://example.com/')).toBe(false);
  });

  it('takes an IP address as it is', () => {
    expect(hostsAbove('192.168.1.10')).toEqual(['192.168.1.10']);
    expect(isFor(['http://168.1.10'], 'http://192.168.1.10/')).toBe(false);
    expect(hostsOf(['http://192.168.1.10/a', 'http://192.168.1.10/b'])).toEqual(
      ['192.168.1.10'],
    );
  });

  it('opens web addresses only: an address is data, never code', () => {
    expect(isWebAddress('https://example.com')).toBe(true);
    expect(isWebAddress('example.com/login')).toBe(true);
    expect(isWebAddress('javascript:alert(1)')).toBe(false);
    expect(isWebAddress('javascript://example.com/%0Aalert(1)')).toBe(false);
    expect(isWebAddress('data:text/html,<script>1</script>')).toBe(false);
    expect(isWebAddress('file:///etc/passwd')).toBe(false);
    expect(isWebAddress('')).toBe(false);
  });
});

describe('new passwords', () => {
  it('draws every number below the limit, and none beyond', () => {
    const seen = new Set<number>();
    for (let round = 0; round < 2000; round += 1) {
      seen.add(randomBelow(7));
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(randomBelow(1)).toBe(0);
    expect(() => randomBelow(0)).toThrow(RangeError);
    expect(() => randomBelow(70000)).toThrow(RangeError);
  });

  it('has no modulo bias: values the random bytes could not spread evenly are drawn again', () => {
    // 65536 % 7 = 2: the two highest values (0xFFFE, 0xFFFF) are thrown away.
    const bytes = [
      [0xff, 0xff],
      [0xff, 0xfe],
      [0x00, 0x09],
    ];
    const spy = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation((array) => {
        (array as unknown as Uint8Array).set(bytes.shift()!);
        return array;
      });
    try {
      expect(randomBelow(7)).toBe(2);
      expect(bytes).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('never uses Math.random', () => {
    const spy = vi.spyOn(Math, 'random');
    generatePassword();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('makes passwords of the length and the kinds asked for', () => {
    const password = generatePassword();
    expect(password).toHaveLength(GENERATOR_DEFAULT.length);
    for (const set of Object.values(CHARACTER_SETS)) {
      expect([...password].some((char) => set.includes(char))).toBe(true);
    }
    const digits = generatePassword({
      length: 40,
      lower: false,
      upper: false,
      digits: true,
      symbols: false,
    });
    expect(digits).toMatch(/^[0-9]{40}$/);
    expect(generatePassword({ ...GENERATOR_DEFAULT, length: 3 })).toHaveLength(
      8,
    );
    expect(
      generatePassword({ ...GENERATOR_DEFAULT, length: 9999 }),
    ).toHaveLength(128);
    expect(generatePassword()).not.toBe(generatePassword());
  });

  it('refuses a master password that is short or only looks long', () => {
    expect(masterPasswordProblem('kurz')).toBe('short');
    expect(masterPasswordProblem('aaaaaaaaaaaaaaaa')).toBe('weak');
    expect(masterPasswordProblem('1234567890123456')).toBe('weak');
    expect(masterPasswordProblem('abcdefghijklmnop')).toBe('weak');
    expect(masterPasswordProblem('Tresor-Hauptpasswort-Äpfel-4711')).toBeNull();
    expect(masterPasswordProblem('korrekt pferd batterie klammer')).toBeNull();
    expect(strengthOf('Tresor-Hauptpasswort-Äpfel-4711').level).toBe(3);
    expect(strengthOf('').bits).toBe(0);
  });
});

describe('one-time codes', () => {
  // RFC 6238, appendix B: the secret is the ASCII text 12345678901234567890.
  const SHA1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const SHA256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA====';
  const uri = (secret: string, algorithm: string) =>
    `otpauth://totp/ProGeo:technik?secret=${secret}&digits=8&algorithm=${algorithm}`;

  it('are the ones of RFC 6238', () => {
    expect(totpCode(uri(SHA1, 'SHA1'), 59_000)?.code).toBe('94287082');
    expect(totpCode(uri(SHA1, 'SHA1'), 1_111_111_109_000)?.code).toBe(
      '07081804',
    );
    expect(totpCode(uri(SHA1, 'SHA1'), 20_000_000_000_000)?.code).toBe(
      '65353130',
    );
    expect(totpCode(uri(SHA256, 'SHA256'), 59_000)?.code).toBe('46119246');
    expect(totpCode(uri(SHA256, 'SHA256'), 1_111_111_109_000)?.code).toBe(
      '68084774',
    );
  });

  it('take the plain secret as authenticator apps show it', () => {
    const spaced = 'gezd gnbv gy3t qojq gezd gnbv gy3t qojq';
    expect(totpCode(spaced, 59_000)).toEqual({ code: '287082', remaining: 1 });
    expect(totpCode(SHA1, 60_000)?.remaining).toBe(30);
  });

  it('say so if a value is no secret', () => {
    expect(parseTotp('')).toBeNull();
    expect(parseTotp('nicht base32!')).toBeNull();
    expect(parseTotp('otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ')).toBeNull();
    expect(parseTotp(`otpauth://totp/x?secret=${SHA1}&digits=99`)).toBeNull();
    expect(
      parseTotp(`otpauth://totp/x?secret=${SHA1}&algorithm=MD5`),
    ).toBeNull();
    expect(totpCode('otpauth://totp/x')).toBeNull();
  });
});

describe('the clipboard', () => {
  let written: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    written = [];
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
  });

  afterEach(async () => {
    await clearCopied();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('is emptied again after a while', async () => {
    expect(await copySecret('geheim')).toBe(true);
    await vi.advanceTimersByTimeAsync((CLIPBOARD_SECONDS - 1) * 1000);
    expect(written).toEqual(['geheim']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(written).toEqual(['geheim', '']);
  });

  it('counts from the last copy, and is emptied at once when asked (the vault locks)', async () => {
    await copySecret('eins');
    await vi.advanceTimersByTimeAsync(20_000);
    await copySecret('zwei');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(written).toEqual(['eins', 'zwei']);
    await clearCopied();
    expect(written).toEqual(['eins', 'zwei', '']);
    // Nothing left to empty - not again when the timer would have run.
    await vi.advanceTimersByTimeAsync(60_000);
    await clearCopied();
    expect(written).toHaveLength(3);
  });

  it('says so if the browser does not let the page copy', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async () => {
          throw new Error('NotAllowedError');
        },
      },
    });
    expect(await copySecret('geheim')).toBe(false);
  });
});
