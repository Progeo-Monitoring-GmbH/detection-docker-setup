import { describe, expect, it } from 'vitest';
import {
  assignLine,
  type BandEdit,
  type BandLine,
  type BandProposal,
  bandsToStore,
  countByStatus,
  drawLine,
  editedRows,
  type Fraction,
  initialEdit,
  joinLines,
  lineOf,
  moveEnd,
  pointLookup,
  removeLine,
  splitLine,
} from './dmTransferBands';

const proposal = (id: number, status: BandProposal['status'], hadEnd = false): BandProposal => ({
  id,
  sensor_order: id,
  name: null,
  status,
  had_end: hadEnd,
  nx: status === 'found' || status === 'shared' ? 0.1 : null,
  ny: status === 'found' || status === 'shared' ? 0.2 : null,
  nx_end: status === 'found' || status === 'shared' ? 0.6 : null,
  ny_end: status === 'found' || status === 'shared' ? 0.2 : null,
  start: null,
  end: null,
  length: null,
});

const proposals = [
  proposal(1, 'found'),
  proposal(2, 'shared'),
  proposal(3, 'found', true),
  proposal(4, 'unclear'),
  proposal(5, 'no_line'),
];

describe('bandsToStore', () => {
  it('stores the found bands of points without an end, the guessed splits if wanted', () => {
    const ids = (options: { includeShared: boolean; replaceExisting: boolean }) =>
      bandsToStore(proposals, options).map((entry) => entry.id);

    expect(ids({ includeShared: true, replaceExisting: false })).toEqual([1, 2]);
    expect(ids({ includeShared: false, replaceExisting: false })).toEqual([1]);
    expect(ids({ includeShared: true, replaceExisting: true })).toEqual([1, 2, 3]);
  });

  it('always stores the edited bands, never the removed ones', () => {
    const rows = [
      { ...proposal(3, 'found', true), status: 'edited' as const },
      {
        ...proposal(6, 'found'),
        status: 'removed' as const,
        nx: null,
        nx_end: null,
      },
    ];

    expect(bandsToStore(rows, { includeShared: false, replaceExisting: false }).map((row) => row.id)).toEqual([3]);
  });
});

describe('countByStatus', () => {
  it('counts every status', () => {
    expect(countByStatus(proposals)).toEqual({
      found: 2,
      shared: 1,
      edited: 0,
      unclear: 1,
      no_line: 1,
      removed: 0,
    });
  });
});

// A plan twice as wide as high: the geometry runs in its pixels.
const SIZE = { width: 1000, height: 500 };

/** Measure point `id` at `point` with the band `start` -> `end` (image fractions). */
const band = (id: number, point: Fraction, start: Fraction | null, end: Fraction | null): BandProposal => ({
  ...proposal(id, start ? 'found' : 'no_line'),
  start,
  end,
  point,
});

// 1: a horizontal band from (100, 250) to (500, 250) px, its point at the start;
// 2: a band right after it; 3: a point without a band.
const BANDS = [
  band(1, [0.1, 0.5], [0.1, 0.5], [0.5, 0.5]),
  band(2, [0.6, 0.5], [0.6, 0.5], [0.9, 0.5]),
  band(3, [0.5, 0.8], null, null),
];
const pointOf = pointLookup(BANDS);
const start = () => initialEdit(BANDS);

const expectLine = (line: BandLine | null | undefined, from: Fraction, to: Fraction) => {
  expect(line).toBeTruthy();
  [...line!.start, ...line!.end].forEach((value, index) => expect(value).toBeCloseTo([...from, ...to][index], 6));
};

const loose = (edit: BandEdit) => edit.lines.filter((line) => line.sensor === null);

describe('band edits', () => {
  it('starts with the detected bands, nothing edited', () => {
    const edit = start();

    expect(edit.lines.map((line) => line.sensor)).toEqual([1, 2]);
    expect(editedRows(BANDS, edit, null, SIZE)).toEqual(BANDS);
  });

  it('moves an end along the band - shorter, longer, never past the other end', () => {
    const longer = moveEnd(start(), 'band-1', 'end', [0.7, 0.6], SIZE);
    expectLine(lineOf(longer, 1), [0.1, 0.5], [0.7, 0.5]);
    expect(longer.edited).toEqual([1]);

    expectLine(lineOf(moveEnd(start(), 'band-1', 'end', [0.3, 0.4], SIZE), 1), [0.1, 0.5], [0.3, 0.5]);
    // Past the start: it stops 2 px after it.
    expectLine(lineOf(moveEnd(start(), 'band-1', 'end', [0, 0.5], SIZE), 1), [0.1, 0.5], [0.102, 0.5]);
  });

  it('moves an end freely when asked', () => {
    expectLine(lineOf(moveEnd(start(), 'band-1', 'start', [0.1, 0.6], SIZE, true), 1), [0.1, 0.6], [0.5, 0.5]);
  });

  it('splits a band: its point keeps the piece it lies on, the rest is loose', () => {
    const edit = splitLine(start(), 'band-1', [0.3, 0.52], SIZE, pointOf);

    expectLine(lineOf(edit, 1), [0.1, 0.5], [0.3, 0.5]);
    expect(loose(edit)).toHaveLength(1);
    expectLine(loose(edit)[0], [0.3, 0.5], [0.5, 0.5]);
    expect(edit.edited).toEqual([1]);

    // A point at the far end keeps that piece - starting at the point.
    const atEnd = splitLine(start(), 'band-1', [0.3, 0.5], SIZE, () => [0.5, 0.5]);
    expectLine(lineOf(atEnd, 1), [0.5, 0.5], [0.3, 0.5]);
  });

  it('joins a band and a loose piece from end to end', () => {
    const split = splitLine(start(), 'band-1', [0.3, 0.5], SIZE, pointOf);
    const piece = loose(split)[0].key;

    const joined = joinLines(split, 'band-1', piece, SIZE, pointOf);
    expectLine(lineOf(joined, 1), [0.1, 0.5], [0.5, 0.5]);
    expect(loose(joined)).toHaveLength(0);

    // A loose piece joined into a band: the band's point keeps it.
    const intoPiece = joinLines(split, piece, 'band-1', SIZE, pointOf);
    expectLine(lineOf(intoPiece, 1), [0.1, 0.5], [0.5, 0.5]);
  });

  it('joins two bands: the other point has no band then', () => {
    const edit = joinLines(start(), 'band-1', 'band-2', SIZE, pointOf);

    expectLine(lineOf(edit, 1), [0.1, 0.5], [0.9, 0.5]);
    expect(lineOf(edit, 2)).toBeNull();
    const rows = editedRows(BANDS, edit, null, SIZE);
    expect(rows.map((row) => row.status)).toEqual(['edited', 'removed', 'no_line']);
  });

  it('gives a line to a point, oriented from it; its old point loses it', () => {
    const edit = assignLine(start(), 'band-2', 3, SIZE, () => [0.9, 0.5]);

    expectLine(lineOf(edit, 3), [0.9, 0.5], [0.6, 0.5]);
    expect(lineOf(edit, 2)).toBeNull();
    expect(edit.edited).toEqual([2, 3]);
  });

  it('draws a band from its point, in place of the old one; a click is no band', () => {
    const edit = drawLine(start(), 1, [0.4, 0.5], [0.1, 0.5], SIZE, pointOf);

    expect(edit.lines.filter((line) => line.sensor === 1)).toHaveLength(1);
    expectLine(lineOf(edit, 1), [0.1, 0.5], [0.4, 0.5]);
    expect(drawLine(start(), 3, [0.5, 0.8], [0.5005, 0.8], SIZE, pointOf)).toEqual(start());
  });

  it('removes a band', () => {
    const edit = removeLine(start(), 'band-1');

    expect(lineOf(edit, 1)).toBeNull();
    expect(edit.edited).toEqual([1]);
  });

  it('turns edited bands into nx/ny by the frame and measures them', () => {
    const frame = {
      x: [2, -0.1] as [number, number],
      y: [-1, 1] as [number, number],
    };
    const edit = moveEnd(start(), 'band-1', 'end', [0.6, 0.5], SIZE);

    const [row] = editedRows(BANDS, edit, frame, SIZE);
    expect(row.status).toBe('edited');
    expect([row.nx, row.ny, row.nx_end, row.ny_end].map((value) => Number(value!.toFixed(6)))).toEqual([
      0.1, 0.5, 1.1, 0.5,
    ]);
    // 500 px of the plan's 1000.
    expect(row.length).toBeCloseTo(0.5);
    // Without the frame: not stored.
    expect(
      bandsToStore(editedRows(BANDS, edit, null, SIZE), {
        includeShared: true,
        replaceExisting: true,
      }),
    ).toEqual(BANDS.slice(1, 2));
  });
});
