import { describe, expect, it, vi } from 'vitest';
import {
  getProjectTypeLabel,
  isSmartexIoProject,
  planVisualization,
  productStatusProfile,
  PROJECT_TYPE_BRAND_LABELS,
  PROJECT_TYPE_LABEL_KEYS,
} from './projectType';

const t = (key: string) => `t(${key})`;

describe('getProjectTypeLabel', () => {
  it('returns a dash for null/undefined values', () => {
    expect(getProjectTypeLabel(t, null)).toBe('–');
    expect(getProjectTypeLabel(t, undefined)).toBe('–');
    expect(getProjectTypeLabel(t, null, 'Fallback')).toBe('–');
  });

  it('returns brand names literally without translating', () => {
    const spy = vi.fn(t);
    expect(getProjectTypeLabel(spy, 1)).toBe('smartex® dm');
    expect(getProjectTypeLabel(spy, 2)).toBe('geologger');
    expect(getProjectTypeLabel(spy, 3)).toBe('smartex® is');
    expect(getProjectTypeLabel(spy, 10)).toBe('smartex® io');
    expect(getProjectTypeLabel(spy, 7)).toBe('smartex® mx-PEEL');
    expect(getProjectTypeLabel(spy, 11)).toBe('smartex® vt');
    expect(spy).not.toHaveBeenCalled();
  });

  it('translates generic project types via their i18n keys', () => {
    expect(getProjectTypeLabel(t, 0)).toBe('t(objekt_project_type_unknown)');
    expect(getProjectTypeLabel(t, 4)).toBe('t(objekt_project_type_development)');
    expect(getProjectTypeLabel(t, 5)).toBe('t(objekt_project_type_versuchsprojekte)');
    expect(getProjectTypeLabel(t, 99)).toBe('t(objekt_project_type_sonstige)');
  });

  it('treats 0 as a real value, not as missing', () => {
    expect(getProjectTypeLabel(t, 0)).not.toBe('–');
  });

  it('uses the fallback label for unknown values, else the number itself', () => {
    expect(getProjectTypeLabel(t, 42, 'Backend label')).toBe('Backend label');
    expect(getProjectTypeLabel(t, 42)).toBe('42');
    expect(getProjectTypeLabel(t, 42, null)).toBe('42');
  });

  it('prefers a known label over a given fallback', () => {
    expect(getProjectTypeLabel(t, 1, 'other')).toBe('smartex® dm');
    expect(getProjectTypeLabel(t, 4, 'other')).toBe('t(objekt_project_type_development)');
  });
});

describe('isSmartexIoProject', () => {
  it('is true only for the smartex io project type (no more LoRaWan type 6)', () => {
    expect(isSmartexIoProject(10)).toBe(true);
    [0, 1, 2, 3, 4, 5, 6, 7, 11, 99, null, undefined].forEach((value) =>
      expect(isSmartexIoProject(value)).toBe(false),
    );
  });
});

describe('planVisualization', () => {
  it('draws each smartex® product its own way on the plan', () => {
    expect(planVisualization(7)).toBe('heatmap'); // mx-PEEL
    // mx-al: the heatmap, one field per heat limitation (as on /analyse).
    expect(planVisualization(9)).toBe('heatmap');
    expect(planVisualization(3)).toBe('tiles'); // is: the Sensoransicht
    expect(planVisualization(8)).toBe('segments'); // mx-va
    expect(planVisualization(1)).toBe('lines'); // dm
    expect(planVisualization(11)).toBe('points'); // vt
  });

  it('falls back to the heatmap for every other type', () => {
    [0, 2, 4, 5, 10, 99, 42, null, undefined].forEach((value) =>
      expect(planVisualization(value)).toBe('heatmap'),
    );
  });

});

describe('productStatusProfile', () => {
  it('lists the sensors below the plan for dm and vt only', () => {
    [1, 11].forEach((value) => expect(productStatusProfile(value).sensorTable).toBe(true));
    [0, 2, 3, 6, 7, 8, 9, 10, 99, null, undefined].forEach((value) =>
      expect(productStatusProfile(value).sensorTable).toBe(false),
    );
  });

  it('lets the heat only glow along the dm band lines - a field everywhere else', () => {
    expect(productStatusProfile(1).heatSpread).toBe('glow');
    [0, 2, 3, 7, 8, 9, 10, 11, 99, null].forEach((value) =>
      expect(productStatusProfile(value).heatSpread).toBe('field'),
    );
  });

  it('keeps the resolved Verdachtsstellen of the mx systems only', () => {
    [7, 8, 9].forEach((value) => expect(productStatusProfile(value).keepsResolved).toBe(true));
    [0, 1, 2, 3, 10, 11, 99, null].forEach((value) =>
      expect(productStatusProfile(value).keepsResolved).toBe(false),
    );
  });

  it('gives every product without its own profile the plain heatmap', () => {
    expect(productStatusProfile(2)).toEqual({
      visualization: 'heatmap',
      sensorTable: false,
      heatSpread: 'field',
      keepsResolved: false,
    });
    expect(productStatusProfile(42)).toEqual(productStatusProfile(null));
  });
});

describe('project type tables', () => {
  it('brand and i18n tables do not overlap', () => {
    const brand = Object.keys(PROJECT_TYPE_BRAND_LABELS);
    Object.keys(PROJECT_TYPE_LABEL_KEYS).forEach((key) => expect(brand).not.toContain(key));
  });
});
