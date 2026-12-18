// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { useHeatmapVersion } from './heatmapVersion';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
/** The hook's last answer, written by the probe after each render. */
const seen: { current: ReturnType<typeof useHeatmapVersion> | null } = { current: null };

const Probe = ({ isStaff, projectType }: { isStaff: boolean; projectType: number }) => {
  const answer = useHeatmapVersion(isStaff, projectType);
  useEffect(() => {
    seen.current = answer;
  });
  return null;
};

const show = async (isStaff: boolean, projectType = 7) => {
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(<Probe isStaff={isStaff} projectType={projectType} />));
  return seen.current!;
};

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host = null;
  seen.current = null;
  localStorage.clear();
});

describe('useHeatmapVersion', () => {
  it('shows v1 to everyone by default', async () => {
    expect(await show(false)).toMatchObject({ version: 'v1', canSwitch: false });
    await act(async () => root?.unmount());
    expect(await show(true)).toMatchObject({ version: 'v1', canSwitch: true });
  });

  it('lets staff switch to v2 and keeps it in the browser - customers stay on v1', async () => {
    const staff = await show(true);
    await act(async () => staff.pick('v2'));
    expect(seen.current!.version).toBe('v2');
    await act(async () => root?.unmount());
    expect((await show(true)).version).toBe('v2');
    await act(async () => root?.unmount());
    expect((await show(false)).version).toBe('v1');
  });

  it('gives smartex dm v1 only', async () => {
    localStorage.setItem('progeo.heatmap.version', 'v2');
    expect(await show(true, 1)).toMatchObject({ version: 'v1', canSwitch: false });
  });
});
