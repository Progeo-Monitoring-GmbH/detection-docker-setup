import { describe, expect, it, vi } from 'vitest';

vi.mock('../axiosConfig', () => ({ default: {} }));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));

const { chooseRun } = await import('./useScreenRuns');

const runs = ['bugs-2026-12-05', '2026-11-18_235532'].map((run) => ({
  run,
  created: '',
  images: 1,
  notes: 0,
}));

describe('chooseRun', () => {
  it("takes a link's run (the top bar's bug report) over the shown one", () => {
    expect(chooseRun(runs, '2026-11-18_235532', 'bugs-2026-12-05')).toBe(
      'bugs-2026-12-05',
    );
  });

  it('keeps the shown run while it exists, else the newest', () => {
    expect(chooseRun(runs, '2026-11-18_235532')).toBe('2026-11-18_235532');
    expect(chooseRun(runs, 'gone', 'also-gone')).toBe('bugs-2026-12-05');
    expect(chooseRun([], 'gone')).toBeNull();
  });
});
