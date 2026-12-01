// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeatLimitationBar, useHeatLimitationEditor, type HeatLimitationEditor } from './HeatLimitationEditor';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The heat limitation editor: areas, cut-outs and hard borders drawn and stored. */

const api = vi.hoisted(() => ({ posts: [] as Array<{ url: string; data: Record<string, unknown> }> }));
vi.mock('../../axiosConfig', () => ({
  default: {
    perform_post: (_auth: unknown, url: string, data: Record<string, unknown>, ok: (response: unknown) => void) => {
      api.posts.push({ url, data });
      ok({ data: { heat_limitations: [] } });
    },
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: () => undefined }) }));
vi.mock('../ui/Snackbar.jsx', () => ({ showRequestError: () => undefined, showSuccessBar: () => undefined }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options?.number != null ? `${key} ${options.number}` : key),
  }),
}));

const STORED: HeatLimitation[] = [
  { id: 'a1', name: '', points: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]] },
  { id: 'c1', name: '', kind: 'cutout', points: [[0.2, 0.2], [0.3, 0.2], [0.3, 0.3]] },
  { id: 'a2', name: 'Halle', points: [[0.5, 0.5], [0.9, 0.5], [0.9, 0.9]] },
  { id: 'b1', name: '', kind: 'barrier', points: [[0.45, 0], [0.45, 1]] },
];
const PLAN: SensorHeatmapLageplanData = { id: 7, location_id: 3, heat_limitations: STORED };
const PLANS = [PLAN];
const WORLD = { width: 100, height: 100 };

let root: Root;
let container: HTMLDivElement;
// The editor of the last render - handed out by the harness after each render.
const latest: { editor: HeatLimitationEditor | null } = { editor: null };

const Harness = ({ onEditor }: { onEditor: (editor: HeatLimitationEditor) => void }) => {
  const current = useHeatLimitationEditor({ plans: PLANS, plan: PLAN, editable: true });
  useEffect(() => onEditor(current));
  return <HeatLimitationBar editor={current} testId="hl" />;
};
const editor = () => latest.editor!;

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) => act(() => byTestId(id)?.click());

beforeEach(() => {
  api.posts = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <Harness
        onEditor={(current) => {
          latest.editor = current;
        }}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('HeatLimitationBar', () => {
  it('numbers the stored limitations per kind', () => {
    const chips = [...container.querySelectorAll('[data-testid="hl-chip"]')].map((chip) => [
      chip.getAttribute('data-kind'),
      chip.textContent,
    ]);
    expect(chips).toEqual([
      ['area', 'heat_limit_numbered 1'],
      ['cutout', 'heat_limit_numbered_cutout 1'],
      ['area', 'Halle'],
      ['barrier', 'heat_limit_numbered_barrier 1'],
    ]);
  });

  it('cuts a rectangle out and stores it as a cut-out', () => {
    click('hl-cutout');
    expect(editor().draft?.kind).toBe('cutout');
    act(() => editor().setRectangle([0.6, 0.2], [0.3, 0.4]));
    expect(editor().draft?.points).toEqual([[0.3, 0.2], [0.6, 0.2], [0.6, 0.4], [0.3, 0.4]]);
    expect(byTestId('hl-hint')?.textContent).toContain('heat_limit_hint_rect');

    click('hl-confirm');

    expect(api.posts).toEqual([{
      url: '/v1/location/3/heat-limitations/',
      data: { lageplan_id: 7, id: undefined, name: '', kind: 'cutout', points: [[0.3, 0.2], [0.6, 0.2], [0.6, 0.4], [0.3, 0.4]] },
    }]);
  });

  it('stores a hard border from two points - an area needs three', () => {
    click('hl-barrier');
    act(() => editor().addPoint([0.5, 0.1], WORLD));
    expect((byTestId('hl-confirm') as HTMLButtonElement).disabled).toBe(true);
    act(() => editor().addPoint([0.5, 0.9], WORLD));
    expect((byTestId('hl-confirm') as HTMLButtonElement).disabled).toBe(false);
    expect(byTestId('hl-hint')?.textContent).not.toContain('heat_limit_hint_rect');

    click('hl-confirm');

    expect(api.posts[0].data).toMatchObject({ kind: 'barrier', points: [[0.5, 0.1], [0.5, 0.9]] });
  });

  it('puts a point of an edited hard border on its line, never on a closing edge', () => {
    act(() => editor().edit(STORED[3]));
    act(() => editor().addPoint([0.45, 0.5], WORLD));

    expect(editor().draft?.points).toEqual([[0.45, 0], [0.45, 0.5], [0.45, 1]]);
  });

  it('copies limitations with their kind', async () => {
    await act(async () => {
      await editor().copyAreas([STORED[1]]);
    });

    expect(api.posts[0].data).toMatchObject({ kind: 'cutout', points: STORED[1].points });
  });
});
