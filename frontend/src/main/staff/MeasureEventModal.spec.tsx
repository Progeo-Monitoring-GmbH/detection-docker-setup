// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./MeasureEventPeek', () => ({
  default: ({ id }: { id: number }) => <div data-testid="peek">event {id}</div>,
}));

const { default: MeasureEventModal } = await import('./MeasureEventModal');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});

const render = (id: number | null, onHide = () => {}) =>
  act(async () => {
    root.render(
      <MemoryRouter>
        <MeasureEventModal id={id} onHide={onHide} />
      </MemoryRouter>,
    );
  });

describe('MeasureEventModal', () => {
  it('is closed without an event', async () => {
    await render(null);
    expect(document.querySelector('[data-testid="measure-event-modal"]')).toBeNull();
  });

  it('shows the event in the modal, with a link to it on the measure events page', async () => {
    await render(41);
    expect(document.querySelector('[data-testid="peek"]')!.textContent).toBe('event 41');
    expect(document.querySelector('[data-testid="measure-event-modal-page"]')!.getAttribute('href')).toBe(
      '/staff/measure-events/?event=41',
    );
  });

  it('closes with its close button', async () => {
    const onHide = vi.fn();
    await render(41, onHide);
    act(() => document.querySelector<HTMLButtonElement>('.btn-close')!.click());
    expect(onHide).toHaveBeenCalled();
  });
});
