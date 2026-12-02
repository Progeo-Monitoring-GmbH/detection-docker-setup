import { describe, expect, it } from 'vitest';
import {
  climateOf,
  corruptKindKeys,
  eventDuration,
  fadeHint,
  funnelHint,
  halfLife,
  jumpKey,
  kpiFormats,
  rainKey,
  sensorsHint,
} from './measureEventKpisData';

describe('kpiFormats', () => {
  const fmt = kpiFormats('de');

  it('shows hours up to two days, days beyond', () => {
    expect(fmt.hours(null)).toBe('–');
    expect(fmt.hours(22.4)).toBe('22 h');
    expect(fmt.hours(60)).toBe('2,5 d');
  });

  it('clamps shares to 0..100 %', () => {
    expect(fmt.pct(null)).toBe('–');
    expect(fmt.pct(1.4)).toBe('100 %');
    expect(fmt.pct(-0.2)).toBe('0 %');
  });
});

describe('eventDuration', () => {
  it('measures onset to end, else the feature as at least', () => {
    expect(
      eventDuration(
        {},
        {
          onsetAt: '2026-03-01T10:00:00',
          peakAt: '2026-03-01T14:00:00',
          endAt: '2026-03-02T08:00:00',
        },
      ),
    ).toEqual({ duration: 22, running: false, toPeak: 4 });
    expect(eventDuration({ duration_h: 30 }, { onsetAt: null })).toEqual({
      duration: 30,
      running: true,
      toPeak: null,
    });
  });
});

describe('reading aids', () => {
  it('names simultaneous onsets of three sensors and more', () => {
    expect(sensorsHint(3, 2)?.key).toBe('me_kpi_simultaneous');
    expect(sensorsHint(2, 2)).toBeNull();
    expect(sensorsHint(3, null)).toBeNull();
  });

  it('places the jump on WP, EP or both', () => {
    expect(jumpKey(null)).toBeNull();
    expect(jumpKey(0.1)).toBe('me_kpi_jump_wp');
    expect(jumpKey(0.9)).toBe('me_kpi_jump_ep');
    expect(jumpKey(0.5)).toBe('me_kpi_jump_both');
  });

  it('reads the fade from the rest after 5 days first', () => {
    expect(fadeHint(0.1, 0.9, null)?.key).toBe('me_kpi_retain_fades');
    expect(fadeHint(0.7, null, 0.9)?.key).toBe('me_kpi_retain_stays');
    expect(fadeHint(0.5, 0.6, 0.9)?.key).toBe('me_kpi_dist_typical');
    expect(fadeHint(null, 0.2, 0.8)?.key).toBe('me_kpi_leak_typical');
    expect(fadeHint(null, null, null)).toBeNull();
  });

  it('has no half-life beyond 500 h', () => {
    expect(halfLife(null)).toBeNull();
    expect(halfLife(600)).toBeNull();
    expect(halfLife(10)).toBeCloseTo(6.93, 2);
  });

  it('reads a funnel as leak-, an area as disturbance-typical', () => {
    expect(funnelHint('funnel')?.tone).toBe('leak');
    expect(funnelHint('area')?.tone).toBe('dist');
    expect(funnelHint('point')).toBeNull();
    expect(funnelHint(null)).toBeNull();
  });

  it('knows rain only from true / false', () => {
    expect(rainKey(true)).toBe('me_kpi_rain');
    expect(rainKey(false)).toBe('me_kpi_no_rain');
    expect(rainKey(null)).toBe('me_kpi_rain_unknown');
    expect(rainKey(1)).toBe('me_kpi_rain_unknown');
  });

  it('lists the corruption kinds found', () => {
    expect(corruptKindKeys({ corrupt_frozen: 2, corrupt_glitch: 0 })).toEqual([
      'me_kpi_corrupt_frozen',
    ]);
  });
});

describe('climateOf', () => {
  it('prefers the outdoor dew point', () => {
    const climate = climateOf(
      {
        dew_point_mean: 4,
        device_dew_point_mean: 9,
        dew_corr: 0.5,
        device_dew_corr: 0.1,
      },
      'rules-3',
    );
    expect(climate).toMatchObject({
      hasDew: true,
      fromDevice: false,
      dewCorr: 0.5,
    });
  });

  it("falls back to the device's own one, rules-2 always", () => {
    expect(climateOf({ device_dew_point_mean: 9 }, 'rules-3').fromDevice).toBe(
      true,
    );
    expect(climateOf({ dew_point_mean: 4 }, 'rules-2').fromDevice).toBe(true);
    expect(climateOf({}, 'rules-1')).toMatchObject({
      legacy: true,
      hasDew: false,
    });
  });
});
