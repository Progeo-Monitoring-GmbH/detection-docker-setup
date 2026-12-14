// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The panels have their own specs (MeasuringModulesPanel.spec.tsx, ModuleCodesPanel.spec.tsx).
vi.mock('./MeasuringModulesPanel', () => ({ default: () => <div data-testid="measuring-modules-panel" /> }));
vi.mock('./ModuleCodesPanel', () => ({ default: () => <div data-testid="module-codes-panel" /> }));

const { default: MeasuringModulesView } = await import('./MeasuringModulesView');

describe('MeasuringModulesView', () => {
  it('shows the inventory and the QR codes of the measuring modules', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<MeasuringModulesView />));

    const page = container.querySelector('[data-testid="page-measuring-modules"]');
    expect(page?.querySelector('[data-testid="measuring-modules-panel"]')).not.toBeNull();
    expect(page?.querySelector('[data-testid="module-codes-panel"]')).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });
});
