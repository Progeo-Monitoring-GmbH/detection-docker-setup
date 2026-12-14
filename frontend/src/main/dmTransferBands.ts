/**
 * The bands of dm-Transfer (DmTransferStep): the proposals of the backend
 * (helper/dm_transfer.py) and the edits made to them on the plan before they
 * are stored - an end moved (shorter or longer), a band split in two or two
 * joined, a piece given to another measure point, a band drawn or removed.
 *
 * Positions are fractions of the plan image (as the proposals' start/end);
 * the geometry runs in image pixels (`size`), where lengths and angles are
 * true. A band's start is its end nearer the measure point (as the CAD import
 * has it) - kept so by every edit except moving an end by hand.
 */

export type BandStatus = 'found' | 'shared' | 'unclear' | 'no_line' | 'edited' | 'removed';

export type Fraction = [number, number];

export type PlanSize = { width: number; height: number };

/** Image fractions -> nx/ny under the plan's alignment: nx = x[0] * fx + x[1],
 * ny = y[0] * fy + y[1] (backend dm_transfer.fraction_frame). */
export type FractionFrame = { x: [number, number]; y: [number, number] };

export type BandProposal = {
  id: number;
  sensor_order: number;
  name: string | null;
  status: BandStatus;
  /** The point had a band end already. */
  had_end: boolean;
  nx: number | null;
  ny: number | null;
  nx_end: number | null;
  ny_end: number | null;
  /** Image fractions, for the preview. */
  start: Fraction | null;
  end: Fraction | null;
  /** The measure point (image fraction). */
  point?: Fraction | null;
  /** Share of the plan's longest side. */
  length: number | null;
};

/** A line on the plan: the band of measure point `sensor`, or (null) a loose
 * piece - left over from a split, stored only once it is given to a point. */
export type BandLine = {
  key: string;
  sensor: number | null;
  start: Fraction;
  end: Fraction;
};

export type BandEdit = {
  lines: BandLine[];
  /** Measure points whose band was edited (moved, split, joined, drawn or removed). */
  edited: number[];
  /** Numbers the next new line's key. */
  next: number;
};

export const STATUS_LABELS: Record<BandStatus, string> = {
  found: 'Found',
  shared: 'Split by guess',
  unclear: 'Unclear',
  no_line: 'No line',
  edited: 'Edited',
  removed: 'Removed',
};

export const STATUSES: BandStatus[] = ['found', 'shared', 'edited', 'unclear', 'no_line', 'removed'];

/** Pieces shorter than this (image pixels) are no band. */
export const MIN_PIXELS = 2;

// ------------------------------------------------------------------ geometry

type Vec = [number, number];

const toPixels = ([fx, fy]: Fraction, size: PlanSize): Vec => [fx * size.width, fy * size.height];
const toFraction = ([x, y]: Vec, size: PlanSize): Fraction => [x / size.width, y / size.height];
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const along = (origin: Vec, unit: Vec, t: number): Vec => [origin[0] + unit[0] * t, origin[1] + unit[1] * t];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1];
const norm = (a: Vec) => Math.hypot(a[0], a[1]);

/** The line's length in image pixels. */
export const linePixels = (line: Pick<BandLine, 'start' | 'end'>, size: PlanSize) =>
  norm(minus(toPixels(line.end, size), toPixels(line.start, size)));

/** Image pixels from `at` to the segment `line`. */
const distanceToLine = (line: Pick<BandLine, 'start' | 'end'>, at: Fraction, size: PlanSize) => {
  const a = toPixels(line.start, size);
  const d = minus(toPixels(line.end, size), a);
  const p = minus(toPixels(at, size), a);
  const length2 = dot(d, d);
  const t = length2 > 0 ? Math.min(Math.max(dot(p, d) / length2, 0), 1) : 0;
  return norm(minus(p, [d[0] * t, d[1] * t]));
};

/** The line with its end nearer `point` as start (unchanged without a point). */
const oriented = <T extends Pick<BandLine, 'start' | 'end'>>(line: T, point: Fraction | null, size: PlanSize): T => {
  if (!point) {
    return line;
  }
  const p = toPixels(point, size);
  const fromStart = norm(minus(toPixels(line.start, size), p));
  const fromEnd = norm(minus(toPixels(line.end, size), p));
  return fromEnd < fromStart ? { ...line, start: line.end, end: line.start } : line;
};

/** The measure point of a sensor (image fraction) - where its band starts. */
export type PointOf = (sensor: number | null) => Fraction | null;

export const pointLookup = (proposals: BandProposal[]): PointOf => {
  const points = new Map(proposals.map((proposal) => [proposal.id, proposal.point ?? proposal.start ?? null]));
  return (sensor) => (sensor === null ? null : (points.get(sensor) ?? null));
};

// --------------------------------------------------------------------- edits

export const initialEdit = (proposals: BandProposal[]): BandEdit => ({
  lines: proposals.flatMap((proposal) =>
    proposal.start && proposal.end
      ? [
          {
            key: `band-${proposal.id}`,
            sensor: proposal.id,
            start: proposal.start,
            end: proposal.end,
          },
        ]
      : [],
  ),
  edited: [],
  next: 1,
});

export const lineOf = (edit: BandEdit, sensor: number) => edit.lines.find((line) => line.sensor === sensor) ?? null;

const markEdited = (edited: number[], ...sensors: (number | null)[]) => {
  const added = sensors.filter((sensor): sensor is number => sensor !== null && !edited.includes(sensor));
  return added.length ? [...edited, ...added] : edited;
};

const newKey = (edit: BandEdit) => `line-${edit.next}`;

/**
 * One end (`which`) of the line moved to `to`: along the line (shorter or
 * longer - never past its other end), or `free`ly (its direction changes too).
 */
export const moveEnd = (
  edit: BandEdit,
  key: string,
  which: 'start' | 'end',
  to: Fraction,
  size: PlanSize,
  free = false,
): BandEdit => {
  const line = edit.lines.find((candidate) => candidate.key === key);
  if (!line) {
    return edit;
  }
  const fixed = toPixels(which === 'start' ? line.end : line.start, size);
  const moving = toPixels(which === 'start' ? line.start : line.end, size);
  const target = toPixels(to, size);
  let moved: Vec;
  if (free) {
    if (norm(minus(target, fixed)) < MIN_PIXELS) {
      return edit;
    }
    moved = target;
  } else {
    const direction = minus(moving, fixed);
    const length = norm(direction);
    if (length === 0) {
      return edit;
    }
    const unit: Vec = [direction[0] / length, direction[1] / length];
    moved = along(fixed, unit, Math.max(dot(minus(target, fixed), unit), MIN_PIXELS));
  }
  const changed = { ...line, [which]: toFraction(moved, size) };
  return {
    ...edit,
    lines: edit.lines.map((candidate) => (candidate.key === key ? changed : candidate)),
    edited: markEdited(edit.edited, line.sensor),
  };
};

/**
 * The line cut in two at `at` (projected onto it): a band's measure point
 * keeps the piece nearer it (the line's key), the other is a loose piece.
 * A loose line becomes two loose pieces.
 */
export const splitLine = (edit: BandEdit, key: string, at: Fraction, size: PlanSize, pointOf: PointOf): BandEdit => {
  const line = edit.lines.find((candidate) => candidate.key === key);
  if (!line) {
    return edit;
  }
  const a = toPixels(line.start, size);
  const direction = minus(toPixels(line.end, size), a);
  const length = norm(direction);
  if (length < 2 * MIN_PIXELS) {
    return edit;
  }
  const unit: Vec = [direction[0] / length, direction[1] / length];
  const t = Math.min(Math.max(dot(minus(toPixels(at, size), a), unit), MIN_PIXELS), length - MIN_PIXELS);
  const cut = toFraction(along(a, unit, t), size);
  const first = { start: line.start, end: cut };
  const second = { start: cut, end: line.end };
  const point = pointOf(line.sensor);
  const keepFirst = !point || distanceToLine(first, point, size) <= distanceToLine(second, point, size);
  const [kept, rest] = keepFirst ? [first, second] : [second, first];
  return {
    lines: [
      ...edit.lines.map((candidate) =>
        candidate.key === key ? oriented({ ...line, ...kept }, point, size) : candidate,
      ),
      { key: newKey(edit), sensor: null, ...rest },
    ],
    edited: markEdited(edit.edited, line.sensor),
    next: edit.next + 1,
  };
};

/**
 * The lines `key` and `otherKey` joined into one from end to end of both (the
 * two ends farthest apart): it keeps `key` and its measure point - or, for a
 * loose piece, the other's. A measure point whose band is joined into
 * another's has no band then.
 */
export const joinLines = (
  edit: BandEdit,
  key: string,
  otherKey: string,
  size: PlanSize,
  pointOf: PointOf,
): BandEdit => {
  const line = edit.lines.find((candidate) => candidate.key === key);
  const other = edit.lines.find((candidate) => candidate.key === otherKey);
  if (!line || !other || line === other) {
    return edit;
  }
  const ends = [line.start, line.end, other.start, other.end];
  let best: [Fraction, Fraction] = [line.start, line.end];
  let bestLength = -1;
  ends.forEach((from, i) =>
    ends.slice(i + 1).forEach((to) => {
      const length = norm(minus(toPixels(to, size), toPixels(from, size)));
      if (length > bestLength) {
        best = [from, to];
        bestLength = length;
      }
    }),
  );
  const sensor = line.sensor ?? other.sensor;
  const joined = oriented({ key, sensor, start: best[0], end: best[1] }, pointOf(sensor), size);
  return {
    ...edit,
    lines: edit.lines.flatMap((candidate) => {
      if (candidate.key === otherKey) {
        return [];
      }
      return [candidate.key === key ? joined : candidate];
    }),
    edited: markEdited(edit.edited, line.sensor, other.sensor),
  };
};

/** The line given to measure point `sensor` (in place of its band, if it had
 * one); a measure point it belonged to has no band then. */
export const assignLine = (edit: BandEdit, key: string, sensor: number, size: PlanSize, pointOf: PointOf): BandEdit => {
  const line = edit.lines.find((candidate) => candidate.key === key);
  if (!line || line.sensor === sensor) {
    return edit;
  }
  const assigned = oriented({ ...line, sensor }, pointOf(sensor), size);
  return {
    ...edit,
    lines: edit.lines.flatMap((candidate) => {
      if (candidate.key === key) {
        return [assigned];
      }
      return candidate.sensor === sensor ? [] : [candidate];
    }),
    edited: markEdited(edit.edited, line.sensor, sensor),
  };
};

/** A band drawn from `from` to `to` for measure point `sensor` (in place of its band). */
export const drawLine = (
  edit: BandEdit,
  sensor: number,
  from: Fraction,
  to: Fraction,
  size: PlanSize,
  pointOf: PointOf,
): BandEdit => {
  if (linePixels({ start: from, end: to }, size) < MIN_PIXELS) {
    return edit;
  }
  const drawn = oriented({ key: newKey(edit), sensor, start: from, end: to }, pointOf(sensor), size);
  return {
    lines: [...edit.lines.filter((line) => line.sensor !== sensor), drawn],
    edited: markEdited(edit.edited, sensor),
    next: edit.next + 1,
  };
};

/** The line removed - its measure point has no band then. */
export const removeLine = (edit: BandEdit, key: string): BandEdit => {
  const line = edit.lines.find((candidate) => candidate.key === key);
  if (!line) {
    return edit;
  }
  return {
    ...edit,
    lines: edit.lines.filter((candidate) => candidate !== line),
    edited: markEdited(edit.edited, line.sensor),
  };
};

// ------------------------------------------------------------- rows & store

const normalized = (frame: FractionFrame, [fx, fy]: Fraction): [number, number] => [
  frame.x[0] * fx + frame.x[1],
  frame.y[0] * fy + frame.y[1],
];

const NO_ENDS = { nx: null, ny: null, nx_end: null, ny_end: null };

/**
 * The proposals as edited: an edited measure point's band is its line now
 * ("edited", nx/ny by `frame` - none without one) or gone ("removed").
 */
export const editedRows = (
  proposals: BandProposal[],
  edit: BandEdit,
  frame: FractionFrame | null,
  size: PlanSize | null,
): BandProposal[] =>
  proposals.map((proposal) => {
    if (!edit.edited.includes(proposal.id)) {
      return proposal;
    }
    const line = lineOf(edit, proposal.id);
    if (!line) {
      return {
        ...proposal,
        status: 'removed',
        start: null,
        end: null,
        length: null,
        ...NO_ENDS,
      };
    }
    const [nx, ny] = frame ? normalized(frame, line.start) : [null, null];
    const [nx_end, ny_end] = frame ? normalized(frame, line.end) : [null, null];
    return {
      ...proposal,
      status: 'edited',
      start: line.start,
      end: line.end,
      nx,
      ny,
      nx_end,
      ny_end,
      length: size ? linePixels(line, size) / Math.max(size.width, size.height) : null,
    };
  });

/** The bands to store: the edited ones, the found ones (and, if wanted, the
 * guessed splits) - those only for points without an end unless existing
 * ends are replaced. */
export const bandsToStore = (
  rows: BandProposal[],
  { includeShared, replaceExisting }: { includeShared: boolean; replaceExisting: boolean },
) =>
  rows.filter(
    (row) =>
      row.nx !== null &&
      row.nx_end !== null &&
      (row.status === 'edited' ||
        ((row.status === 'found' || (includeShared && row.status === 'shared')) && (replaceExisting || !row.had_end))),
  );

export const countByStatus = (rows: BandProposal[]) =>
  Object.fromEntries(STATUSES.map((status) => [status, rows.filter((row) => row.status === status).length])) as Record<
    BandStatus,
    number
  >;
