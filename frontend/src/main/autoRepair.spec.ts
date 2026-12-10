import { describe, expect, it } from 'vitest';
import {
  autoPlaces,
  autoRepairProblem,
  autoRepairWarnings,
  freeNumbers,
  joinCables,
  mpleLabel,
  newBadgeProblem,
  newBadges,
  newPoints,
  nextOpenLine,
  orderedMarks,
  orderedNames,
  previewPoints,
  reviewedCables,
  separateCables,
  type AutoCable,
  type AutoOrderResult,
} from './autoRepair';

const cable = (number: number | null, marks: Array<[number, number]>, extra: Partial<AutoCable> = {}): AutoCable => ({
  number,
  label: number == null ? null : `MPLE ${String(number).padStart(2, '0')}`,
  inferred: false,
  confidence: 0.9,
  head_known: number != null,
  line: [marks[0] ?? [0, 0], marks[marks.length - 1] ?? [0, 0]],
  marks,
  ...extra,
});

const result = (cables: AutoCable[], extra: Partial<AutoOrderResult> = {}): AutoOrderResult => ({
  lageplan_id: 7,
  cables,
  marks: cables.reduce((sum, c) => sum + c.marks.length, 0),
  marks_off_cable: 0,
  labels: cables.filter((c) => c.number != null).length,
  inferred: 0,
  unlabelled: cables.filter((c) => c.number == null).length,
  missing_numbers: [],
  points: 0,
  ocr: true,
  ...extra,
});

const point = (id: number, order: number) => ({ id, sensor_order: order, nx: 0.5, ny: 0.5, name: null });

describe('auto-repair order', () => {
  it('numbers the marks line by line, by MPLE number, each from its head', () => {
    const cables = reviewedCables(
      result([cable(2, [[0.5, 0.1], [0.6, 0.1]]), cable(1, [[0.1, 0.1], [0.2, 0.1], [0.3, 0.1]])]),
      {},
    );

    expect(orderedMarks(cables)).toEqual([[0.1, 0.1], [0.2, 0.1], [0.3, 0.1], [0.5, 0.1], [0.6, 0.1]]);
    // Each named "<MPLE>-<POS>" from its head - the Klemmliste finds the point by it.
    expect(orderedNames(cables)).toEqual(['1-1', '1-2', '1-3', '2-1', '2-2']);
  });

  it('puts the points by their number onto the marks in order', () => {
    const marks: Array<[number, number]> = [[0.1, 0.2], [0.3, 0.4]];
    // Stored out of order, numbers 5 and 9.
    const places = autoPlaces([point(11, 9), point(12, 5)], marks);

    expect(places).toEqual([
      { id: 12, sensor_order: 5, nx: 0.1, ny: 0.2 },
      { id: 11, sensor_order: 9, nx: 0.3, ny: 0.4 },
    ]);
  });

  it('shows new points for the marks beyond the points, numbered after the highest', () => {
    const marks: Array<[number, number]> = [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3]];
    const created = newPoints(1, marks, 40);

    expect(created).toEqual([
      { id: -1, sensor_order: 41, nx: 0.2, ny: 0.2, name: null },
      { id: -2, sensor_order: 42, nx: 0.3, ny: 0.3, name: null },
    ]);
    const shown = previewPoints([point(1, 1)], autoPlaces([point(1, 1)], marks), created);
    expect(shown.map((p) => [p.sensor_order, p.nx])).toEqual([[1, 0.1], [41, 0.2], [42, 0.3]]);
  });

  it('leaves the highest numbers where they are when there are fewer marks', () => {
    const places = autoPlaces([point(1, 1), point(2, 2), point(3, 3)], [[0.1, 0.1]]);
    expect(places.map((place) => place.id)).toEqual([1]);
    const shown = previewPoints([point(1, 1), point(2, 2)], places);
    expect(shown.map((p) => [p.nx, p.ny])).toEqual([[0.1, 0.1], [0.5, 0.5]]);
  });

  it('takes the review: a number for an unreadable line and a turned direction', () => {
    const answer = result([cable(1, [[0.1, 0.1]]), cable(null, [[0.9, 0.9], [0.8, 0.8]])]);
    const before = reviewedCables(answer, {});
    // A line without a number doesn't stop applying - it is left out until it has one.
    expect(autoRepairProblem(before)).toBeNull();
    expect(orderedMarks(before)).toEqual([[0.1, 0.1]]);
    expect(autoRepairWarnings(answer, before, 1)[0]).toBe(
      '1 MPLE line(s) without a number - their 2 sensor mark(s) are left out until they have one (applying again places them).',
    );

    const after = reviewedCables(answer, { 1: { number: 2, reversed: true } });
    expect(autoRepairProblem(after)).toBeNull();
    expect(after[1].line).toEqual([[0.8, 0.8], [0.9, 0.9]]);
    expect(orderedMarks(after)).toEqual([[0.1, 0.1], [0.8, 0.8], [0.9, 0.9]]);
  });

  it('offers the short gaps, freed and created numbers as badges - never one a line has', () => {
    const answer = result(
      [cable(2, [[0.1, 0.1]]), cable(5, [[0.2, 0.2]]), cable(70, [[0.3, 0.3]]), cable(null, [[0.4, 0.4]])],
      // 1, 3-4 are gaps; 6-69 is no run of the plan.
      { missing_numbers: [1, 3, 4, ...Array.from({ length: 64 }, (_, i) => i + 6)] },
    );

    expect(freeNumbers(answer, reviewedCables(answer, {}))).toEqual([1, 3, 4]);
    // MPLE 3 given to the unreadable line, MPLE 5 taken from its line, 99 created.
    const reviewed = reviewedCables(answer, { 3: { number: 3 }, 1: { number: null } });
    expect(freeNumbers(answer, reviewed, [99])).toEqual([1, 4, 5, 99]);
  });

  it('refuses a new badge a line or a badge has already', () => {
    const answer = result([cable(2, [[0.1, 0.1]])], { missing_numbers: [1] });
    const cables = reviewedCables(answer, {});
    const free = freeNumbers(answer, cables);

    expect(newBadgeProblem(7, cables, free)).toBeNull();
    expect(newBadgeProblem(2, cables, free)).toBe('MPLE 2 belongs to a line already');
    expect(newBadgeProblem(1, cables, free)).toBe('MPLE 1 is a badge already');
    expect(newBadgeProblem(0, cables, free)).toBe('A number from 1 up');
  });

  it('reads one number or a range of new badges - the taken ones of a range skipped', () => {
    const answer = result([cable(2, [[0.1, 0.1]])], { missing_numbers: [1] });
    const cables = reviewedCables(answer, {});
    const free = freeNumbers(answer, cables);

    expect(newBadges('7', cables, free)).toEqual({ numbers: [7], skipped: [], problem: null });
    expect(newBadges(' 50 - 56 ', cables, free).numbers).toEqual([50, 51, 52, 53, 54, 55, 56]);
    expect(newBadges('56–50', cables, free).numbers).toHaveLength(7);
    expect(newBadges('1-3', cables, free)).toEqual({ numbers: [3], skipped: [1, 2], problem: null });
    expect(newBadges('2', cables, free).problem).toBe('MPLE 2 belongs to a line already');
    expect(newBadges('1-2', cables, free).problem).toBe("MPLE 1-2: every number is a line's or a badge already");
    expect(newBadges('1-500', cables, free).problem).toBe('At most 100 numbers at once');
    expect(newBadges('5,6', cables, free).problem).toBe('A number from 1 up, or a range like 50-56');
    expect(newBadges('', cables, free).numbers).toEqual([]);
  });

  it('moves on to the next line without a number', () => {
    const answer = result([cable(1, [[0.1, 0.1]]), cable(null, [[0.2, 0.2]]), cable(null, []), cable(null, [[0.4, 0.4]])]);
    const cables = reviewedCables(answer, {});

    expect(nextOpenLine(cables, null)).toBe(1);
    expect(nextOpenLine(cables, 1)).toBe(3);
    expect(nextOpenLine(cables, 3)).toBe(1);
    expect(nextOpenLine(reviewedCables(answer, { 1: { number: 2 }, 3: { number: 3 } }), 1)).toBeNull();
    expect(mpleLabel(6)).toBe('MPLE 06');
    expect(mpleLabel(145)).toBe('MPLE 145');
  });

  it('refuses a number given twice and a plan without marks', () => {
    const answer = result([cable(1, [[0.1, 0.1]]), cable(null, [[0.9, 0.9]])]);
    expect(autoRepairProblem(reviewedCables(answer, { 1: { number: 1 } }))).toBe('MPLE 1 used twice');
    expect(autoRepairProblem(reviewedCables(result([cable(1, [])]), {}))).toBe(
      'No sensor marks found on the MPLE lines',
    );
  });

  it('leaves a rejected line out - its number is free again', () => {
    const answer = result([cable(1, [[0.1, 0.1]]), cable(2, [[0.5, 0.5]]), cable(3, [[0.9, 0.9]])]);
    const cables = reviewedCables(answer, { 1: { rejected: true } });

    expect(cables[1].rejected).toBe(true);
    expect(orderedMarks(cables)).toEqual([[0.1, 0.1], [0.9, 0.9]]);
    expect(orderedNames(cables)).toEqual(['1-1', '3-1']);
    expect(freeNumbers(answer, cables)).toEqual([2]);
    // Its number may go to another line - no "used twice".
    expect(autoRepairProblem(reviewedCables(answer, { 1: { rejected: true }, 2: { number: 2 } }))).toBeNull();
    expect(autoRepairWarnings(answer, cables, 2)).toContain('1 line(s) rejected - their sensor marks are left out.');
  });

  it('joins the pieces of a broken line - at its end, turned where needed', () => {
    // MPLE 4 runs from x 0.1 to 0.3; the plan broke it, its rest (0.6 back to 0.4) has no label.
    const head = cable(4, [[0.1, 0.5], [0.2, 0.5], [0.3, 0.5]]);
    const rest = cable(null, [[0.6, 0.5], [0.5, 0.5], [0.4, 0.5]]);
    const answer = result([rest, head]);

    // Picked from the unlabelled piece: the labelled one is the line, the other its part.
    const joined = joinCables(answer, {}, 0, 1);
    expect(joined.line).toBe(1);
    const cables = reviewedCables(answer, joined.edits);

    expect(cables.map((c) => c.index)).toEqual([1]);
    expect(cables[0].number).toBe(4);
    expect(cables[0].joined).toEqual([0]);
    expect(cables[0].line).toEqual([[0.1, 0.5], [0.6, 0.5]]);
    expect(cables[0].segments).toHaveLength(2);
    expect(cables[0].links).toEqual([[[0.3, 0.5], [0.4, 0.5]]]);
    expect(orderedNames(cables)).toEqual(['4-1', '4-2', '4-3', '4-4', '4-5', '4-6']);
    expect(orderedMarks(cables).map(([x]) => x)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);

    // Apart again: two lines, the rest without a number.
    const apart = reviewedCables(answer, separateCables(joined.edits, 1));
    expect(apart.map((c) => [c.index, c.number, c.marks.length])).toEqual([[0, null, 3], [1, 4, 3]]);
  });

  it('joins two unlabelled pieces at the nearest ends - the number of either', () => {
    const left = cable(null, [[0.3, 0.5], [0.2, 0.5]]);
    const right = cable(null, [[0.4, 0.5], [0.5, 0.5]], { number: 7, head_known: false });
    const answer = result([left, right]);

    const joined = joinCables(answer, {}, 0, 1);
    const [line] = reviewedCables(answer, joined.edits);

    // The numbered piece is the line; the head unknown, the other goes on at its nearer end - the head.
    expect(joined.line).toBe(1);
    expect(line.number).toBe(7);
    expect(line.marks.map(([x]) => x)).toEqual([0.2, 0.3, 0.4, 0.5]);
    // A third piece joins the whole line.
    const third = result([left, right, cable(null, [[0.6, 0.5]])]);
    const more = joinCables(third, joined.edits, 1, 2);
    expect(reviewedCables(third, more.edits).map((c) => c.joined)).toEqual([[0, 2]]);
  });

  it('warns about counts that differ, inferred numbers and unknown directions', () => {
    const answer = result([cable(1, [[0.1, 0.1], [0.2, 0.2]], { inferred: true }), cable(null, [[0.5, 0.5], [0.6, 0.6]])], {
      marks_off_cable: 2,
    });
    const warnings = autoRepairWarnings(answer, reviewedCables(answer, { 1: { number: 2 } }), 3);

    expect(warnings).toEqual([
      '4 sensor marks but 3 measure points - 1 new measure point(s) are created for the marks beyond them.',
      '2 sensor mark(s) lie on no MPLE line and are left out.',
      'Some numbers were inferred (label unreadable) - check them on the plan.',
      'Lines without a readable label have no known start - check their direction.',
    ]);
  });
});
