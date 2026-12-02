import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { MeasureEventRow } from './measureEvents';
import {
  activeFilterLabels,
  deletesOpened,
  matchingDelete,
  nextOnLoadStep,
  orderingOf,
  projectLabelOf,
  readListParams,
  sortOf,
  staleDelete,
  withSearch,
} from './measureEventsViewState';

const row = (id: number, extra: Partial<MeasureEventRow> = {}) =>
  ({ id, project_id: 4161, location_name: null, ...extra }) as MeasureEventRow;

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction;

describe('readListParams', () => {
  it('defaults: my unreviewed events, first page, no event', () => {
    expect(readListParams(new URLSearchParams())).toMatchObject({
      mine: 'unreviewed',
      origin: null,
      complete: null,
      q: '',
      seed: null,
      page: 1,
      pageSize: 50,
      eventId: null,
    });
  });

  it('takes only valid values', () => {
    const params = readListParams(
      new URLSearchParams(
        'mine=all&origin=manual&complete=0&seed=12&page=3&page_size=100&event=7',
      ),
    );
    expect(params).toMatchObject({
      mine: 'all',
      origin: 'manual',
      complete: '0',
      seed: '12',
      page: 3,
      pageSize: 100,
      eventId: 7,
    });
    const invalid = readListParams(
      new URLSearchParams(
        'origin=x&complete=2&seed=-1&page=1.5&page_size=33&event=0',
      ),
    );
    expect(invalid).toMatchObject({
      origin: null,
      complete: null,
      seed: null,
      page: 1,
      pageSize: 50,
      eventId: null,
    });
  });
});

describe('ordering', () => {
  it('maps ?ordering= to the sort column and back', () => {
    expect(sortOf(null)).toEqual({ fieldId: undefined, asc: true });
    expect(sortOf('-onset_at')).toEqual({ fieldId: 'onset', asc: false });
    expect(orderingOf('onset', 'desc')).toBe('-onset_at');
    expect(orderingOf('device', 'asc')).toBeNull();
  });
});

describe('withSearch', () => {
  it('searches from the first page, a number in all projects', () => {
    const next = withSearch(
      new URLSearchParams('project=4161&page=3'),
      ' 2449 ',
    );
    expect(next.toString()).toBe('q=2449');
    expect(
      withSearch(new URLSearchParams('project=4161&q=old'), 'pump').toString(),
    ).toBe('project=4161&q=pump');
    expect(withSearch(new URLSearchParams('q=old'), '  ').toString()).toBe('');
  });
});

describe('labels', () => {
  it('names the project by a row of it, else by its number', () => {
    expect(projectLabelOf('4161', [row(1, { location_name: 'Hall B' })])).toBe(
      'Hall B',
    );
    expect(projectLabelOf('99', [row(1)])).toBe('99');
    expect(projectLabelOf(null, [row(1)])).toBeNull();
  });

  it('lists the active filters', () => {
    const params = readListParams(
      new URLSearchParams('project=4161&complete=1&origin=manual&q=pump'),
    );
    expect(activeFilterLabels(t, params, 'Hall B', 'leak')).toEqual([
      'me_chip_project {"project":"Hall B"}',
      'me_class_leak',
      'me_complete',
      'me_origin_manual',
      'me_mine_unreviewed',
      '"pump"',
    ]);
    expect(
      activeFilterLabels(
        t,
        readListParams(new URLSearchParams('mine=all')),
        null,
        null,
      ),
    ).toEqual([]);
  });
});

describe('nextOnLoadStep', () => {
  const loaded = { count: 3, pages: 2, elements: [row(1), row(2)] };

  it('opens the first row not shown yet', () => {
    expect(nextOnLoadStep(loaded, new Set([1]), 1)).toEqual({
      done: true,
      changes: { event: '2' },
    });
  });

  it('pages on, then closes the detail at the end', () => {
    expect(nextOnLoadStep(loaded, new Set([1, 2]), 1)).toEqual({
      done: false,
      changes: { page: '2' },
    });
    expect(nextOnLoadStep(loaded, new Set([1, 2]), 2)).toEqual({
      done: true,
      changes: { event: null },
    });
  });
});

describe('deletes', () => {
  it('asks for all of the filters only within the cap', () => {
    expect(matchingDelete({ total: 0, reviewed: 0, by_class: {} }, 10)).toBe(
      'nothing',
    );
    expect(matchingDelete({ total: 11, reviewed: 0, by_class: {} }, 10)).toBe(
      'too_many',
    );
    expect(matchingDelete({ total: 4, reviewed: 1, by_class: {} }, 10)).toEqual(
      {
        ids: null,
        count: 4,
        reviewed: 1,
      },
    );
  });

  it('asks again with the server numbers after a 409 on all of the filters', () => {
    const error = {
      response: { status: 409, data: { count: 6, reviewed: 2 } },
    };
    expect(staleDelete(error, null)).toEqual({
      ids: null,
      count: 6,
      reviewed: 2,
    });
    expect(staleDelete(error, [1])).toBeNull();
    expect(staleDelete({ response: { status: 500 } }, null)).toBeNull();
  });

  it('closes the opened event when the delete took it along', () => {
    expect(deletesOpened(5, null)).toBe(true);
    expect(deletesOpened(5, [5, 6])).toBe(true);
    expect(deletesOpened(5, [6])).toBe(false);
    expect(deletesOpened(null, null)).toBe(false);
  });
});
