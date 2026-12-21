import { afterEach, describe, expect, it, vi } from 'vitest';
import { hardReset } from './moduleFlasher';

describe('hardReset', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pulls EN low (RTS) and releases it with IO0 high (DTR off) - the chip boots the firmware', async () => {
    vi.useFakeTimers();
    const signals: string[] = [];
    const transport = {
      setDTR: vi.fn(async (state: boolean) => void signals.push(`DTR=${Number(state)}`)),
      setRTS: vi.fn(async (state: boolean) => void signals.push(`RTS=${Number(state)}`)),
    };

    const done = hardReset(transport);
    await vi.advanceTimersByTimeAsync(400);
    await done;

    expect(signals).toEqual(['DTR=0', 'RTS=1', 'RTS=0']);
  });
});
