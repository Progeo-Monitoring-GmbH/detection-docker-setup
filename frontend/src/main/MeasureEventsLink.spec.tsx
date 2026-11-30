// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MeasureEventsLink from './MeasureEventsLink';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let root: Root | null = null;
let host: HTMLElement | null = null;

const show = async (isStaff: boolean, projectId: number | null) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <MeasureEventsLink isStaff={isStaff} projectId={projectId} />
      </MemoryRouter>,
    );
  });
  return host;
};

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('MeasureEventsLink', () => {
  it('links staff to the measure events of the project', async () => {
    const el = await show(true, 42);
    const link = el.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/staff/measure-events/?project=42');
    expect(link?.textContent).toBe('me_open_from_analysis');
  });

  it('shows nothing to non-staff', async () => {
    const el = await show(false, 42);
    expect(el.querySelector('a')).toBeNull();
  });

  it('shows nothing without a project', async () => {
    const el = await show(true, null);
    expect(el.querySelector('a')).toBeNull();
  });
});
