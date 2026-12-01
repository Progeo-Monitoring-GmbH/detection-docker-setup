// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrainingStats } from './measureEvents';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));

const { MeasureEventsTraining } = await import('./MeasureEventsTraining');

let root: Root | null = null;

const render = async (stats: unknown) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<MeasureEventsTraining stats={stats} />));
};

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = '';
});

const value = (id: string) =>
  document.body.querySelector(`[data-testid="${id}"]`)!.textContent;

const stats = (changes: Partial<TrainingStats> = {}): TrainingStats => ({
  rated_sensors: 42,
  reviewers: 3,
  classes: { leak: { sensors: 17, definite: 4, excluded: 6 } },
  agreement: { pairs: 8, agree: 6, leak_pairs: 5, leak_agree: 4 },
  evaluation: { events: 5400, started: 9, complete: 2 },
  goals: { leak_sensors: 300, leak_definite: 50, evaluation_complete: 100 },
  ...changes,
});

describe('MeasureEventsTraining', () => {
  it('shows the figures against their goals', async () => {
    await render(stats());
    expect(value('me-train-leak')).toContain('17');
    expect(value('me-train-leak')).toContain('/ 300');
    expect(value('me-train-leak')).toContain(
      'me_train_leak_note {"definite":4,"excluded":6}',
    );
    expect(value('me-train-definite')).toContain('4/ 50');
    expect(value('me-train-evaluation')).toContain('2/ 100');
    expect(value('me-train-evaluation')).toContain('{"started":9}');
    expect(value('me-train-agreement-value')).toBe('75 %');
    expect(value('me-train-rated-value')).toBe('42');
    expect(value('me-train-rated')).toContain('me_train_reviewers {"count":3}');
  });

  it('no comparison yet: no agreement figure', async () => {
    await render(
      stats({
        agreement: { pairs: 0, agree: 0, leak_pairs: 0, leak_agree: 0 },
      }),
    );
    expect(value('me-train-agreement-value')).toBe('–');
  });

  it('shows nothing for another answer (loading, an error)', async () => {
    await render(null);
    expect(
      document.body.querySelector('[data-testid="measure-events-training"]'),
    ).toBeNull();
    await act(async () => root?.unmount());
    await render({ count: 0, elements: [] });
    expect(
      document.body.querySelector('[data-testid="measure-events-training"]'),
    ).toBeNull();
  });
});
