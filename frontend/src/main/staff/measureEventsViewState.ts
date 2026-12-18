/**
 * The pure parts of /staff/measure-events/ (MeasureEventsView): the filters
 * and the page as the URL holds them, the list's requests, and the steps
 * through the list after a rating - kept apart from the page, so they can be
 * tested alone.
 */
import type { TFunction } from 'i18next';
import type { RequestError } from '../../hooks/useRequest';
import {
  DEFAULT_PAGE_SIZE,
  measureEventsUrl,
  ORDERING_FIELDS,
  PAGE_SIZES,
  type EventClass,
  type EventOrigin,
  type MeasureEventPage,
  type MeasureEventRow,
  type MeasureEventSummary,
} from './measureEvents';

export const ALL = 'all';
/** ?seed= as the server takes it: a non-negative integer of at most 18 digits. */
const SEED_PATTERN = /^\d{1,18}$/;
const ORIGINS: readonly EventOrigin[] = ['manual', 'detected', 'heatmap'];
const COMPLETES = ['1', '0'] as const;

const COLUMN_BY_ORDERING_FIELD = Object.fromEntries(
  Object.entries(ORDERING_FIELDS).map(([column, field]) => [field, column]),
) as Record<string, string>;

/** `?ordering=-onset_at` as the table's sort column and direction (none: server order). */
export const sortOf = (ordering: string | null) => {
  if (!ordering) {
    return { fieldId: undefined, asc: true };
  }
  const descending = ordering.startsWith('-');
  return {
    fieldId:
      COLUMN_BY_ORDERING_FIELD[descending ? ordering.slice(1) : ordering],
    asc: !descending,
  };
};

/** A column click as `?ordering=` - null: the column has no server ordering. */
export const orderingOf = (columnId: unknown, direction: string) => {
  const field = ORDERING_FIELDS[columnId as keyof typeof ORDERING_FIELDS];
  return field ? `${direction === 'desc' ? '-' : ''}${field}` : null;
};

export const pageOf = (body: any): MeasureEventPage => {
  const elements = (body?.elements || []) as MeasureEventRow[];
  return {
    count: body?.count ?? elements.length,
    pages: body?.pages ?? 1,
    elements,
  };
};

export const summaryOf = (body: any): MeasureEventSummary => ({
  total: body?.total ?? 0,
  reviewed: body?.reviewed ?? 0,
  by_class: body?.by_class ?? {},
});

/** The value if it is one of the allowed ones, else null. */
const oneOf = <T extends string>(
  value: string | null,
  allowed: readonly T[],
): T | null => (allowed.includes(value as T) ? (value as T) : null);

/** An integer query value above `above`, else null. */
const integerAbove = (value: string | null, above: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number > above ? number : null;
};

/** The filters and the page as the URL holds them, so a view can be linked. */
export const readListParams = (searchParams: URLSearchParams) => {
  const seed = searchParams.get('seed');
  const size = Number(searchParams.get('page_size'));
  return {
    project: searchParams.get('project'),
    predicted: searchParams.get('predicted'),
    mine: (searchParams.get('mine') === 'all' ? 'all' : 'unreviewed') as
      'all' | 'unreviewed',
    origin: oneOf(searchParams.get('origin'), ORIGINS),
    complete: oneOf(searchParams.get('complete'), COMPLETES),
    q: searchParams.get('q') ?? '',
    ordering: searchParams.get('ordering'),
    seed: seed && SEED_PATTERN.test(seed) ? seed : null,
    page: integerAbove(searchParams.get('page'), 1) ?? 1,
    pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
    eventId: integerAbove(searchParams.get('event'), 0),
  };
};
export type ListParams = ReturnType<typeof readListParams>;

/** The list's requests: the page shown, the list without its page, the filters with and without the class. */
export const listRequests = ({
  project,
  predicted,
  mine,
  complete,
  origin,
  q,
  ordering,
  seed,
  page,
  pageSize,
}: ListParams) => {
  // The pie leaves the class filter out: it shows all classes of the other filters.
  const otherFilters = { project, mine, complete, origin, search: q } as const;
  const filters = { ...otherFilters, predicted };
  const order = { ordering, seed: ordering ? null : seed };
  return {
    otherFilters,
    filters,
    listUrl: measureEventsUrl({
      ...filters,
      ...order,
      page: page > 1 ? page : null,
      page_size: pageSize !== DEFAULT_PAGE_SIZE ? pageSize : null,
    }),
    // The rows shown so far in this order (any page) - the list without its page.
    listKey: measureEventsUrl({ ...filters, ...order, page_size: pageSize }),
  };
};
export type ListRequests = ReturnType<typeof listRequests>;

/** The query with these changes (null or '': removed). */
export const withChanges = (
  previous: URLSearchParams,
  changes: Record<string, string | null>,
) => {
  const next = new URLSearchParams(previous);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === '') {
      next.delete(key);
    } else {
      next.set(key, value);
    }
  }
  return next;
};

const NUMBER = /^\d+$/;

/**
 * The query with this search, from its first page. A number is looked for in
 * all projects: it replaces the project filter of a link
 * (/staff/measure-events/?project=4161 from a location), else "2449" would
 * find nothing outside project 4161.
 */
export const withSearch = (previous: URLSearchParams, input: string) => {
  const term = input.trim();
  const next = withChanges(previous, { q: term, page: null });
  if (NUMBER.test(term) && next.get('project') !== term) {
    next.delete('project');
  }
  return next;
};

/** A number searched for while a (other) project filters the list. */
export const searchIsProject = (project: string | null, q: string) =>
  project !== null && NUMBER.test(q) && q !== project;

/** The project filter by its location's name if a row of the page shows it, else its number. */
export const projectLabelOf = (
  project: string | null,
  rows: MeasureEventRow[],
) => {
  const projectName = project
    ? rows.find((candidate) => String(candidate.project_id) === project)
        ?.location_name
    : null;
  return projectName ?? project;
};

/** The active filters by name, for the empty list (the project comes from a link). */
export const activeFilterLabels = (
  t: TFunction,
  { project, complete, origin, mine, q }: ListParams,
  projectLabel: string | null | undefined,
  pieClass: EventClass | null,
): string[] =>
  [
    project && t('me_chip_project', { project: projectLabel }),
    pieClass && t(`me_class_${pieClass}`),
    complete && t(complete === '1' ? 'me_complete' : 'me_incomplete'),
    origin && t(`me_origin_${origin}`),
    mine === 'unreviewed' && t('me_mine_unreviewed'),
    q && `"${q}"`,
  ].filter((label): label is string => Boolean(label));

/** The row after the one with this id on the page (undefined: the last or not on it) and its position. */
export const rowAfter = (rows: MeasureEventRow[], id: number) => {
  const position = rows.findIndex((row) => row.id === id);
  return { position, next: position >= 0 ? rows[position + 1] : undefined };
};

/** The page with the saved row in place of its old version. */
export const replaceRow =
  (saved: MeasureEventRow) => (previous: MeasureEventPage | null) =>
    previous
      ? {
          ...previous,
          elements: previous.elements.map((row) =>
            row.id === saved.id ? saved : row,
          ),
        }
      : previous;

/** The page without the saved row (it left the "not rated by me" list). */
export const dropRow =
  (saved: MeasureEventRow) => (previous: MeasureEventPage | null) =>
    previous
      ? {
          ...previous,
          count: Math.max(0, previous.count - 1),
          elements: previous.elements.filter((row) => row.id !== saved.id),
        }
      : previous;

/**
 * Where the detail goes once a page loaded that was read for the next row:
 * rated events move back (fewer ratings first) and later ones move up onto
 * this page - the first row not shown yet, else on to the next page, else
 * the detail closes. `done`: the next row is found (or there is none).
 */
export const nextOnLoadStep = (
  loaded: MeasureEventPage,
  shownBefore: ReadonlySet<number>,
  page: number,
): { done: boolean; changes: Record<string, string | null> } => {
  const unseen = loaded.elements.find((row) => !shownBefore.has(row.id));
  if (unseen) {
    return { done: true, changes: { event: String(unseen.id) } };
  }
  const current = Math.min(page, loaded.pages);
  return current < loaded.pages
    ? { done: false, changes: { page: String(current + 1) } }
    : { done: true, changes: { event: null } };
};

/** A delete waiting for its confirmation: these index ids, or (null) all events of the filters. */
export type PendingDelete = {
  ids: number[] | null;
  count: number;
  reviewed: number;
};

/** The delete of these rows, with how many of them are rated. */
export const rowsDelete = (picked: MeasureEventRow[]): PendingDelete => ({
  ids: picked.map((row) => row.id),
  count: picked.length,
  reviewed: picked.filter((row) => row.review_count > 0).length,
});

/**
 * "All of the filters" with the count right before the dialog (the server
 * deletes only if it still matches) - or why there is nothing to confirm.
 */
export const matchingDelete = (
  current: MeasureEventSummary,
  max: number,
): PendingDelete | 'nothing' | 'too_many' => {
  if (!current.total) {
    return 'nothing';
  }
  if (current.total > max) {
    return 'too_many';
  }
  return { ids: null, count: current.total, reviewed: current.reviewed };
};

/** A 409 on "all of the filters": nothing deleted, the same question with the server's numbers. */
export const staleDelete = (
  error: RequestError,
  ids: number[] | null,
): PendingDelete | null => {
  const changed = error?.response?.data as
    { count?: number; reviewed?: number } | undefined;
  return error?.response?.status === 409 && ids === null && changed?.count
    ? { ids: null, count: changed.count, reviewed: changed.reviewed ?? 0 }
    : null;
};

/** Whether the delete took the opened event along ("all of the filters" may well have). */
export const deletesOpened = (eventId: number | null, ids: number[] | null) =>
  eventId !== null && (ids === null || ids.includes(eventId));
