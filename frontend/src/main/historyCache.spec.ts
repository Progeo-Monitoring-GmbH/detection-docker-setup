import { beforeEach, describe, expect, it } from 'vitest';
import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import { cachedHistory, clearHistoryCache, forgetHistory, historyCacheKey, keepHistory } from './historyCache';

const history = (step: number) => ({ data: {}, timestamps: [], step }) as unknown as SensorHeatmapResponse;

beforeEach(() => clearHistoryCache());

describe('historyCache', () => {
  it('keys by user, view-as-user, demo, location, profile and kind - nothing without a user', () => {
    const key = historyCacheKey({ user_id: 7 }, false, false, 4, 'diff', undefined);
    expect(key).not.toBeNull();
    expect(historyCacheKey({ user_id: 8 }, false, false, 4, 'diff', undefined)).not.toBe(key);
    expect(historyCacheKey({ user_id: 7 }, true, false, 4, 'diff', undefined)).not.toBe(key);
    expect(historyCacheKey({ user_id: 7 }, false, false, 4, 'diff', 'leak')).not.toBe(key);
    expect(historyCacheKey(null, false, false, 4, 'diff', undefined)).toBeNull();
    expect(historyCacheKey({}, false, false, 4, 'diff', undefined)).toBeNull();
  });

  it('keeps, forgets and clears', () => {
    const key = historyCacheKey({ user_id: 7 }, false, false, 4, 'diff', undefined);
    keepHistory(key, { history: history(1800), loadedAt: 1 });
    expect(cachedHistory(key)?.history.step).toBe(1800);
    expect(cachedHistory(historyCacheKey({ user_id: 8 }, false, false, 4, 'diff', undefined))).toBeNull();

    forgetHistory(key);
    expect(cachedHistory(key)).toBeNull();

    keepHistory(key, { history: history(1800), loadedAt: 1 });
    clearHistoryCache();
    expect(cachedHistory(key)).toBeNull();
    keepHistory(null, { history: history(1800), loadedAt: 1 });
    expect(cachedHistory(null)).toBeNull();
  });

  it('holds the last six locations only', () => {
    const keys = [1, 2, 3, 4, 5, 6, 7].map((id) => historyCacheKey({ user_id: 7 }, false, false, id, 'diff', undefined));
    keys.forEach((key, index) => keepHistory(key, { history: history(index), loadedAt: index }));
    expect(cachedHistory(keys[0])).toBeNull();
    expect(cachedHistory(keys[6])?.loadedAt).toBe(6);
    expect(cachedHistory(keys[1])?.loadedAt).toBe(1);
  });
});
