// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { repeatedTestId } from '../../testIds';
import { ColumnBackground } from './SensorColumnsParts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

const renderColumn = (pointedOut: boolean) =>
  act(() =>
    root.render(
      <svg>
        <ColumnBackground
          x={20}
          column={10}
          toY={(value) => value}
          threshold={null}
          selectedColor={null}
          hovered={false}
          pointedOut={pointedOut}
          testId={repeatedTestId('columns-selected', 4)}
        />
      </svg>,
    ),
  );

describe('ColumnBackground', () => {
  it('frames a column pointed out from outside (a hovered measure event\'s sensor)', () => {
    renderColumn(true);
    const frame = container.querySelector('[data-testid="columns-selected-pointed-out"]');
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute('data-test-key')).toBe('4');
    expect(frame!.getAttribute('stroke-width')).toBe('2');
  });

  it('draws no frame otherwise', () => {
    renderColumn(false);
    expect(container.querySelector('[data-testid="columns-selected-pointed-out"]')).toBeNull();
  });
});
