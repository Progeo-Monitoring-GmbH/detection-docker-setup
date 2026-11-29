// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SensorListTable, { SENSOR_PAGE, type SensorListRow } from './SensorListTable';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('./useReadingUnit', () => ({ default: () => ({ unit: 'mv' }) }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // The pager measures itself and asks for the screen width; jsdom has
  // neither ResizeObserver nor matchMedia.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const rowsOf = (count: number): SensorListRow[] =>
  Array.from({ length: count }, (_, index) => ({
    key: String(index + 1),
    label: `dm ${index + 1}`,
    value: index,
    max: index + 1,
    threshold: 100,
  }));

const render = (rows: SensorListRow[]) =>
  act(() => {
    root.render(<SensorListTable rows={rows} />);
  });

const shownRows = () =>
  [...container.querySelectorAll('[data-testid="sensor-list-table-row"]')].map((row) => row.textContent);

describe('SensorListTable', () => {
  it('pages a long list - the first page in the natural sensor order', () => {
    render(rowsOf(40));
    expect(shownRows()).toHaveLength(SENSOR_PAGE);
    expect(shownRows()[0]).toBe('dm 1');
    // The pager with its page sizes.
    const sizes = [...(container.querySelector('select')?.options ?? [])].map((option) => option.value);
    expect(sizes).toEqual(['15', '30', '60', '120']);
  });

  it('shows a short list whole, without a pager', () => {
    render(rowsOf(SENSOR_PAGE));
    expect(shownRows()).toHaveLength(SENSOR_PAGE);
    expect(container.querySelector('select')).toBeNull();
  });
});
