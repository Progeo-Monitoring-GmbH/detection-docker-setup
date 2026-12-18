// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axiosConfig from '../axiosConfig';
import { repairSummary, sensorList, type MxVaRepairResult } from './mxVaRepair';
import MxVaRepairStep from './MxVaRepairStep';

vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('notistack', () => ({ enqueueSnackbar: vi.fn() }));

const FIELD = { id: 'a', name: 'mx 01, mx 02', points: [[0, 0], [1, 0], [1, 1]] as Array<[number, number]> };
const CHECK: MxVaRepairResult = { fields: 1, sensors: 2, ok: [2], moved: [1], created: [], applied: false };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const render = (heatLimitations = [FIELD], onStored = vi.fn()) => {
  act(() => {
    root.render(
      <MxVaRepairStep
        locationId={931203}
        plan={{ id: 5, url: 'media/uploads/lageplan/mx.png', heat_limitations: heatLimitations }}
        canEdit
        onStored={onStored}
      />,
    );
  });
  return onStored;
};

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);

describe('MxVaRepairStep', () => {
  it('asks for the plan PDF when the plan has no measuring fields', () => {
    render([]);
    expect(byTestId('mx-va-repair-no-fields')).not.toBeNull();
    expect(byTestId('mx-va-repair-check')).toBeNull();
  });

  it('checks, then repairs and reloads the points', async () => {
    const post = vi.spyOn(axiosConfig, 'perform_post').mockImplementation(async (_auth, _url, data, onSuccess) => {
      const apply = (data as { apply: boolean }).apply;
      onSuccess({ data: apply ? { ...CHECK, ok: [2], applied: true } : CHECK });
    });
    const onStored = render();
    expect(byTestId('mx-va-repair-fields')!.textContent).toContain('1 field(s) with 2 sensor(s)');

    act(() => (byTestId('mx-va-repair-check') as HTMLElement).click());
    expect(post.mock.calls[0][1]).toBe('/v1/status/measure_points/mx_va/repair/');
    expect(post.mock.calls[0][2]).toEqual({ location_id: 931203, lageplan_id: 5, apply: false });
    expect(byTestId('mx-va-repair-result')!.textContent).toContain('1 of 2 sensor(s) need a repair.');
    expect(byTestId('mx-va-repair-moved')!.textContent).toBe('mx 01');

    act(() => (byTestId('mx-va-repair-apply') as HTMLElement).click());
    expect(post.mock.calls[1][2]).toEqual({ location_id: 931203, lageplan_id: 5, apply: true });
    expect(onStored).toHaveBeenCalledTimes(1);
    expect(byTestId('mx-va-repair-result')!.textContent).toContain('1 sensor(s) moved back onto their field');
  });
});

describe('repairSummary', () => {
  it('says whether anything needs a repair', () => {
    expect(repairSummary({ ...CHECK, moved: [] })).toBe('All 2 sensor(s) lie on their field.');
    expect(sensorList([1, 12, 3], 2)).toBe('mx 01, mx 12, …');
    expect(sensorList([])).toBe('–');
  });
});
