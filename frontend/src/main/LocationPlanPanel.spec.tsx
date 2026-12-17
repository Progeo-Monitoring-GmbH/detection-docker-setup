// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import type { PlanVisualization, ProductStatusProfile } from './projectType';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const translation = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: 'de' } }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => translation,
}));
// The plan views draw on canvas / SVG with layout - stand-ins here, keeping
// the props they got.
const views = vi.hoisted(() => ({ heatmap: null as Record<string, unknown> | null, overlay: null as Record<string, unknown> | null }));
vi.mock('../components/device/SensorHeatmap2D', () => ({
  default: (props: Record<string, unknown>) => {
    views.heatmap = props;
    return <div data-testid="stub-heatmap" />;
  },
}));
vi.mock('../components/device/LageplanZoneOverlay', () => ({
  default: (props: Record<string, unknown>) => {
    views.overlay = props;
    return <div data-testid="stub-overlay" />;
  },
}));

const { default: LocationPlanPanel } = await import('./LocationPlanPanel');

const PLAN = { id: 5, url: '/media/plan.png', is_active: true, name: 'EG' };

/** Two sensors: 1 above the object's 100, 2 disabled (and above as well). */
const heatmapOf = (withPlan: boolean): SensorHeatmapResponse =>
  ({
    timestamps: [100, 200],
    data: { '1': [50, 180], '2': [900, 900] },
    sensor_points: [
      { pos: 1, x: 0.2, y: 0.2, name: 'Bad' },
      { pos: 2, x: 0.6, y: 0.2, name: 'Küche', disabled: true },
      { pos: 2, x: 0.7, y: 0.3, name: 'Küche', disabled: true }, // a second point of sensor 2
    ],
    location: { lageplans: withPlan ? [PLAN] : [] },
  }) as unknown as SensorHeatmapResponse;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  views.heatmap = null;
  views.overlay = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const productOf = (visualization: PlanVisualization, heatSpread: ProductStatusProfile['heatSpread'] = 'field') => ({
  visualization,
  sensorTable: false,
  heatSpread,
  keepsResolved: false,
});

const render = (
  visualization: PlanVisualization,
  heatmap: SensorHeatmapResponse | null,
  denied = false,
  extra: Partial<Parameters<typeof LocationPlanPanel>[0]> = {},
) =>
  act(() => {
    root.render(
      <LocationPlanPanel
        heatmap={heatmap}
        product={productOf(visualization)}
        threshold={100}
        denied={denied}
        alarmSpans={[]}
        {...extra}
      />,
    );
  });

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const states = () =>
  [...container.querySelectorAll('[data-testid="plan-panel-tiles-tile"]')].map((tile) => [
    tile.textContent?.split('sensor_tile_')[0],
    tile.getAttribute('data-state'),
  ]);

describe('LocationPlanPanel - Sensoransicht', () => {
  it('shows smartex® is as one tile per sensor - even with a Lageplan', () => {
    render('tiles', heatmapOf(true));

    expect(container.textContent).toContain('status_sensoransicht_title');
    expect(byTestId('stub-overlay')).toBeNull();
    // Each sensor once, with its newest reading: 180 > 100 is an alarm; 2 is off.
    expect(states()).toEqual([
      ['Bad', 'alarm'],
      ['Küche', 'disabled'],
    ]);
  });

  it('shows the tiles for every product while there is no Lageplan', () => {
    render('segments', heatmapOf(false));

    expect(container.textContent).toContain('status_sensoransicht_title');
    expect(byTestId('plan-panel-tiles')).not.toBeNull();
    expect(byTestId('plan-panel-no-plan')).toBeNull();
  });

  it('keeps the Dachansicht with its plan for the other products', () => {
    render('segments', heatmapOf(true));

    expect(container.textContent).toContain('status_dachansicht_title');
    expect(byTestId('stub-overlay')).not.toBeNull();
    expect(byTestId('plan-panel-tiles')).toBeNull();
  });

  it('shows no tiles without access to the measurements', () => {
    render('tiles', heatmapOf(true), true);

    expect(byTestId('plan-panel-denied')).not.toBeNull();
    expect(byTestId('plan-panel-tiles')).toBeNull();
  });
});

describe('LocationPlanPanel - the plan of a jump', () => {
  const OG = { id: 6, url: '/media/og.png', is_active: true, name: 'OG' };
  const twoPlans = {
    ...heatmapOf(true),
    location: { lageplans: [PLAN, OG] },
  } as unknown as SensorHeatmapResponse;

  const renderJump = (focusPlanId: number | null, focusPlanRevision: number) =>
    act(() => {
      root.render(
        <LocationPlanPanel
          heatmap={twoPlans}
          product={productOf('segments')}
          threshold={100}
          denied={false}
          alarmSpans={[]}
          focusPlanId={focusPlanId}
          focusPlanRevision={focusPlanRevision}
        />,
      );
    });
  const option = (id: number) =>
    container.querySelector<HTMLButtonElement>(
      `[data-testid="plan-panel-plans-option"][data-test-key="${id}"]`,
    )!;
  const shown = () =>
    container
      .querySelector('[data-testid="plan-panel-plans-option"][aria-pressed="true"]')
      ?.getAttribute('data-test-key');

  it('shows the plan a jump asks for - again after another one was picked', () => {
    renderJump(null, 0);
    expect(shown()).toBe('5');

    renderJump(6, 1);
    expect(shown()).toBe('6');

    act(() => option(5).click());
    expect(shown()).toBe('5');

    // The same plan asked for again: the jump wins over the pick.
    renderJump(6, 2);
    expect(shown()).toBe('6');
  });
});

describe('LocationPlanPanel - every plan view as the heatmap', () => {
  const MARKER = { id: 's1', x: 0.2, y: 0.2, lageplan: 5, label: 'A', state: 'neu' as const, strength: 1 };

  it('lets the overlay views select a sensor and show the suspicion points', () => {
    const onSensorSelect = vi.fn();
    render('points', heatmapOf(true), false, {
      selectedSensor: 1,
      highlightedSensor: 2,
      onSensorSelect,
      suspicions: [MARKER, { ...MARKER, id: 'other-plan', lageplan: 9 }],
    });

    expect(views.overlay).toMatchObject({ mode: 'points', selectedPosition: 1, highlightedPosition: 2, onPointClick: onSensorSelect });
    // Only the points of the shown plan.
    expect((views.overlay!.suspicions as Array<{ id: string }>).map((marker) => marker.id)).toEqual(['s1']);
  });

  // Detected in the first frame only (frames at 100 s and 200 s).
  const EARLY = { ...MARKER, id: 'early', seenFrom: 100_000, seenUntil: 150_000 };

  it('shows a Verdachtsstelle only on the frames it was detected in - with the heat', () => {
    render('heatmap', heatmapOf(true), false, { suspicions: [MARKER, EARLY] });
    expect(views.heatmap?.heat).toBe(true);
    act(() => (views.heatmap!.onTimestampChange as (index: number) => void)(1));
    expect((views.heatmap!.suspicions as Array<{ id: string }>).map((marker) => marker.id)).toEqual(['s1']);
  });

  it('shows every Verdachtsstelle of the plan and no heat without module_heatmap_advanced', () => {
    render('heatmap', heatmapOf(true), false, {
      suspicions: [MARKER, EARLY, { ...MARKER, id: 'other-plan', lageplan: 9 }],
      advancedHeat: false,
    });
    act(() => (views.heatmap!.onTimestampChange as (index: number) => void)(1));
    expect(views.heatmap?.heat).toBe(false);
    expect((views.heatmap!.suspicions as Array<{ id: string }>).map((marker) => marker.id)).toEqual(['s1', 'early']);
  });

  it('leaves the frame slider out of the overlay views without module_heatmap_advanced', () => {
    render('points', heatmapOf(true));
    expect(byTestId('plan-panel-frame-slider')).not.toBeNull();
    render('points', heatmapOf(true), false, { advancedHeat: false });
    expect(byTestId('plan-panel-frame-slider')).toBeNull();
    expect(byTestId('stub-overlay')).not.toBeNull();
  });

  it('hands the Verdachtsstelle pointed out to the heatmap, the overlay and its frame slider', () => {
    const onSuspicionHover = vi.fn();
    render('heatmap', heatmapOf(true), false, { highlightedSuspicion: 's1', onSuspicionHover });
    expect(views.heatmap).toMatchObject({ highlightedSuspicion: 's1', onSuspicionHover });

    render('points', heatmapOf(true), false, { highlightedSuspicion: 's1', onSuspicionHover });
    expect(views.overlay?.highlightedSuspicion).toBe('s1');
  });

  it("hands the product's heat spread to the heatmap - the dm glow", () => {
    act(() => {
      root.render(
        <LocationPlanPanel heatmap={heatmapOf(true)} product={productOf('lines', 'glow')} threshold={100} denied={false} alarmSpans={[]} />,
      );
    });
    expect(views.heatmap?.heatSpread).toBe('glow');

    render('heatmap', heatmapOf(true));
    expect(views.heatmap?.heatSpread).toBe('field');
  });
});
