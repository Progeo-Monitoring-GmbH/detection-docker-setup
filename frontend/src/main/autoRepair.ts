/**
 * "Auto-Repair" of the sensor order (step 5 of the Lageplan wizard,
 * LageplanAutoRepair.tsx). The backend (measure_points/auto_order,
 * helper/plan_cables.py) reads the plan's MPLE lines: their number from the
 * "MPLE <n>" label, the head (the end the label lies at) and the sensor
 * marks on them. The sensors are numbered line by line - MPLE 1 from its
 * head, then MPLE 2, ... - so the plan's measure points, by their number,
 * go onto the marks in that order (measure_points/auto_order/apply): the
 * numbers (and with them the readings, names, devices) stay, the dots move;
 * marks beyond the points become new points. For an mx-PEEL plan this runs
 * on its own after the upload (AutoRepairStatus).
 *
 * Pure - the review (numbers given to unreadable lines, a direction turned,
 * a line rejected, the pieces of a broken line joined) is a map of edits over
 * the backend's answer. Lines without a number don't stop applying: they are
 * left out until they have one.
 */
import type { MeasurePoint } from './lageplanWizardUtils';

type Coordinates = [number, number];

export type AutoCable = {
  number: number | null;
  label: string | null;
  /** Not read, but the missing number its label fits best. */
  inferred: boolean;
  confidence: number;
  /** The label was found: the head is its end. */
  head_known: boolean;
  /** Head and end as shares of the image (x, y). */
  line: [Coordinates, Coordinates];
  /** The sensor marks (nx, ny of a measure point) from the head on. */
  marks: Coordinates[];
};

export type AutoOrderResult = {
  lageplan_id: number;
  cables: AutoCable[];
  marks: number;
  marks_off_cable: number;
  labels: number;
  inferred: number;
  unlabelled: number;
  missing_numbers: number[];
  /** The plan's measure points. */
  points: number;
  /** OCR available on the server - without it no label is read. */
  ocr: boolean;
};

/** What the review changed on a line (by its index in the answer): its
 * number, its direction, rejected (no MPLE line - its marks are left out),
 * the lines joined to it (the pieces of a line the plan broke, in the order
 * they were joined - they are part of this one then). */
export type CableEdit = { number?: number | null; reversed?: boolean; rejected?: boolean; joined?: number[] };
export type CableEdits = Record<number, CableEdit>;

type Segment = [Coordinates, Coordinates];

export type ReviewedCable = AutoCable & {
  index: number;
  reversed: boolean;
  /** The number comes from the review, not from the label. */
  numberEdited: boolean;
  /** No MPLE line: its marks are left out, its number is free. */
  rejected: boolean;
  /** The lines joined to it (their indices). */
  joined: number[];
  /** The pieces on the plan: its own and the joined ones. */
  segments: Segment[];
  /** The gaps bridged between the pieces (from one's end to the next one's start). */
  links: Segment[];
};

/** The lines joined to `index` (valid ones only: no line twice, not itself). */
const joinedOf = (result: AutoOrderResult, edits: CableEdits, index: number) =>
  [...new Set(edits[index]?.joined ?? [])].filter(
    (other) => other !== index && Number.isInteger(other) && other >= 0 && other < result.cables.length,
  );

/** The lines that are part of another one. */
const joinedLines = (result: AutoOrderResult, edits: CableEdits) =>
  new Set(result.cables.flatMap((_cable, index) => joinedOf(result, edits, index)));

const distance = ([ax, ay]: Coordinates, [bx, by]: Coordinates) => Math.hypot(ax - bx, ay - by);

/** A line with its joined pieces: each piece goes on at the end nearest to
 * it - at the head too while the head is unknown (no label read), else at the
 * end only - turned where needed, its marks with it. */
const chain = (cable: AutoCable, pieces: AutoCable[]) => {
  let [head, end] = cable.line;
  let marks = cable.marks;
  const segments: Segment[] = [cable.line];
  const links: Segment[] = [];
  pieces.forEach((piece) => {
    const [start, stop] = piece.line;
    const ends = [
      { at: 'end', turned: false, gap: distance(end, start) },
      { at: 'end', turned: true, gap: distance(end, stop) },
      ...(cable.head_known
        ? []
        : [
            { at: 'head', turned: false, gap: distance(head, stop) },
            { at: 'head', turned: true, gap: distance(head, start) },
          ]),
    ];
    const best = ends.reduce((nearest, option) => (option.gap < nearest.gap ? option : nearest));
    const pieceMarks = best.turned ? [...piece.marks].reverse() : piece.marks;
    const [first, last] = best.turned ? [stop, start] : [start, stop];
    segments.push(piece.line);
    if (best.at === 'end') {
      links.push([end, first]);
      marks = [...marks, ...pieceMarks];
      end = last;
    } else {
      links.push([last, head]);
      marks = [...pieceMarks, ...marks];
      head = first;
    }
  });
  return { line: [head, end] as Segment, marks, segments, links };
};

/** The lines with the review applied: numbers given, directions turned,
 * rejected ones marked, joined pieces part of their line (not listed on
 * their own). */
export const reviewedCables = (result: AutoOrderResult, edits: CableEdits): ReviewedCable[] => {
  const parts = joinedLines(result, edits);
  return result.cables.flatMap((cable, index) => {
    if (parts.has(index)) {
      return [];
    }
    const edit = edits[index] ?? {};
    const reversed = Boolean(edit.reversed);
    const joined = joinedOf(result, edits, index);
    const whole = chain(
      cable,
      joined.map((other) => result.cables[other]),
    );
    return [
      {
        ...cable,
        index,
        number: edit.number !== undefined ? edit.number : cable.number,
        numberEdited: edit.number !== undefined,
        reversed,
        rejected: Boolean(edit.rejected),
        joined,
        segments: whole.segments,
        links: whole.links,
        line: reversed ? [whole.line[1], whole.line[0]] : whole.line,
        marks: reversed ? [...whole.marks].reverse() : whole.marks,
      },
    ];
  });
};

/** How much a line says about itself: a number counts most, then a known head. */
const knowledge = (cable: ReviewedCable) => (cable.number != null ? 2 : 0) + (cable.head_known ? 1 : 0);

/**
 * Two lines joined into one (`selected` and `other`, by index): the one that
 * knows more (its number, its head) is the line, the other - with what was
 * joined to it - becomes part of it; the line takes the other's number when
 * it has none. Returns the new edits and the line's index.
 */
export const joinCables = (
  result: AutoOrderResult,
  edits: CableEdits,
  selected: number,
  other: number,
): { edits: CableEdits; line: number } => {
  const cables = reviewedCables(result, edits);
  const first = cables.find((cable) => cable.index === selected);
  const second = cables.find((cable) => cable.index === other);
  if (!first || !second || first.index === second.index) {
    return { edits, line: selected };
  }
  const [line, part] = knowledge(second) > knowledge(first) ? [second, first] : [first, second];
  const edit: CableEdit = {
    ...edits[line.index],
    rejected: false,
    joined: [...line.joined, part.index, ...part.joined],
  };
  if (line.number == null && part.number != null) {
    edit.number = part.number;
  }
  // The part keeps nothing of its own: it is a piece of the line now.
  return { edits: { ...edits, [line.index]: edit, [part.index]: {} }, line: line.index };
};

/** The pieces joined to a line apart again - each a line of its own. */
export const separateCables = (edits: CableEdits, index: number): CableEdits => {
  const { joined: _joined, ...rest } = edits[index] ?? {};
  return { ...edits, [index]: rest };
};

/** The lines that count: not rejected. */
const counted = (cables: ReviewedCable[]) => cables.filter((cable) => !cable.rejected);

/** Missing numbers in runs longer than this are numbers the plan doesn't have
 * (e.g. 52-69 between MPLE 51 and 70) - as the backend's inference
 * (plan_cables.INFER_MAX_RUN). */
const BADGE_MAX_RUN = 3;

/** The numbers the review offers as badges: the gaps of what was read (short
 * runs only), the numbers read at first (free again once taken from their
 * line) and the ones created by hand - each once, without the numbers a line
 * has now, ascending. */
export const freeNumbers = (result: AutoOrderResult, cables: ReviewedCable[], created: number[] = []) => {
  const missing = [...result.missing_numbers].sort((a, b) => a - b);
  const gaps: number[] = [];
  let run: number[] = [];
  missing.forEach((number, index) => {
    if (run.length && number !== missing[index - 1] + 1) {
      if (run.length <= BADGE_MAX_RUN) {
        gaps.push(...run);
      }
      run = [];
    }
    run.push(number);
  });
  if (run.length <= BADGE_MAX_RUN) {
    gaps.push(...run);
  }
  const read = result.cables.map((cable) => cable.number).filter((number): number is number => number != null);
  const used = new Set(
    counted(cables)
      .map((cable) => cable.number)
      .filter((number) => number != null),
  );
  return [...new Set([...gaps, ...read, ...created])].filter((number) => !used.has(number)).sort((a, b) => a - b);
};

/** Why `number` can't be a new badge, else null. */
export const newBadgeProblem = (number: number, cables: ReviewedCable[], free: number[]) => {
  if (!Number.isInteger(number) || number < 1) {
    return 'A number from 1 up';
  }
  if (counted(cables).some((cable) => cable.number === number)) {
    return `MPLE ${number} belongs to a line already`;
  }
  if (free.includes(number)) {
    return `MPLE ${number} is a badge already`;
  }
  return null;
};

/** The most numbers one range of new badges adds - "5-5000" is a typo. */
const BADGE_MAX_RANGE = 100;

/**
 * The new badges typed: one number ("7") or a range ("50-56": all seven,
 * both ends included; "56-50" too). `numbers` are the ones no line and no
 * badge has yet, `skipped` the others of a range; `problem` why none can be
 * added.
 */
export const newBadges = (
  text: string,
  cables: ReviewedCable[],
  free: number[],
): { numbers: number[]; skipped: number[]; problem: string | null } => {
  const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(text);
  if (!match) {
    return { numbers: [], skipped: [], problem: 'A number from 1 up, or a range like 50-56' };
  }
  const first = Number(match[1]);
  const last = match[2] === undefined ? first : Number(match[2]);
  if (first === last) {
    const problem = newBadgeProblem(first, cables, free);
    return { numbers: problem ? [] : [first], skipped: [], problem };
  }
  const [low, high] = first < last ? [first, last] : [last, first];
  if (high - low + 1 > BADGE_MAX_RANGE) {
    return { numbers: [], skipped: [], problem: `At most ${BADGE_MAX_RANGE} numbers at once` };
  }
  const range = Array.from({ length: high - low + 1 }, (_, index) => low + index);
  const numbers = range.filter((number) => newBadgeProblem(number, cables, free) === null);
  const skipped = range.filter((number) => !numbers.includes(number));
  return {
    numbers,
    skipped,
    problem: numbers.length ? null : `MPLE ${low}-${high}: every number is a line's or a badge already`,
  };
};

/** The lines still without a number that have sensor marks (rejected ones left out). */
export const openLines = (cables: ReviewedCable[]) =>
  counted(cables).filter((cable) => cable.number == null && cable.marks.length > 0);

/** The next line still without a number (with sensor marks) after `index` - wrapping around; null when none is left. */
export const nextOpenLine = (cables: ReviewedCable[], index: number | null): number | null => {
  const open = openLines(cables).map((cable) => cable.index);
  if (!open.length) {
    return null;
  }
  return open.find((candidate) => index == null || candidate > index) ?? open[0];
};

/** "MPLE 06" - as the plans write the numbers. */
export const mpleLabel = (number: number) => `MPLE ${String(number).padStart(2, '0')}`;

/** The lines whose marks become points: numbered, not rejected, by number. */
const numberedLines = (cables: ReviewedCable[]) =>
  counted(cables)
    .filter((cable) => cable.number != null && cable.marks.length > 0)
    .sort((a, b) => Number(a.number) - Number(b.number));

/** The marks in sensor order: the numbered lines by number, each from its
 * head - lines without a number (yet) and rejected ones left out. */
export const orderedMarks = (cables: ReviewedCable[]): Coordinates[] =>
  numberedLines(cables).flatMap((cable) => cable.marks);

/** The names of orderedMarks, mark by mark: "<MPLE>-<POS>" ("149-7", the 7th
 * from the line's head) - the Klemmliste finds a sensor's point by it. */
export const orderedNames = (cables: ReviewedCable[]): string[] =>
  numberedLines(cables).flatMap((cable) => cable.marks.map((_mark, index) => `${cable.number}-${index + 1}`));

type AutoPlace = { id: number; sensor_order: number; nx: number; ny: number };

/** The plan's points by their number onto the marks in order - the first
 * number onto the first mark of the lowest MPLE. Points beyond the marks stay. */
export const autoPlaces = (points: MeasurePoint[], marks: Coordinates[]): AutoPlace[] =>
  points
    .map((point) => ({ id: Number(point.id), sensor_order: Number(point.sensor_order) }))
    .filter((point) => Number.isInteger(point.id) && Number.isFinite(point.sensor_order))
    .sort((a, b) => a.sensor_order - b.sensor_order || a.id - b.id)
    .slice(0, marks.length)
    .map((point, index) => ({ ...point, nx: marks[index][0], ny: marks[index][1] }));

/** The marks beyond the plan's points: new points, numbered after the
 * location's highest number (`highest`) - as measure_points/auto_order/apply
 * creates them. Negative ids: not stored yet. */
export const newPoints = (pointCount: number, marks: Coordinates[], highest: number): MeasurePoint[] =>
  marks.slice(pointCount).map(([nx, ny], index) => ({
    id: -(index + 1),
    sensor_order: highest + index + 1,
    nx,
    ny,
    name: null,
  }));

/** The points as the canvas shows them with the new order - moved onto their
 * marks, and the new ones for the marks beyond them. */
export const previewPoints = (points: MeasurePoint[], places: AutoPlace[], created: MeasurePoint[] = []): MeasurePoint[] => {
  const byId = new Map(places.map((place) => [place.id, place]));
  return [
    ...points.map((point) => {
      const place = byId.get(Number(point.id));
      return place ? { ...point, nx: place.nx, ny: place.ny } : point;
    }),
    ...created,
  ];
};

/** Why the order can't be applied yet, else null. Lines without a number
 * don't stop it - they are left out until they have one. */
export const autoRepairProblem = (cables: ReviewedCable[]): string | null => {
  if (!cables.some((cable) => cable.marks.length > 0)) {
    return 'No sensor marks found on the MPLE lines';
  }
  const numbers = counted(cables)
    .filter((cable) => cable.number != null)
    .map((cable) => Number(cable.number));
  const twice = [...new Set(numbers.filter((number, index) => numbers.indexOf(number) !== index))];
  if (twice.length) {
    return `MPLE ${twice.sort((a, b) => a - b).join(', ')} used twice`;
  }
  return null;
};

/** What to check before applying (not blocking). */
export const autoRepairWarnings = (result: AutoOrderResult, cables: ReviewedCable[], pointCount: number) => {
  const warnings: string[] = [];
  const open = openLines(cables);
  if (open.length) {
    const left = open.reduce((sum, cable) => sum + cable.marks.length, 0);
    warnings.push(
      `${open.length} MPLE line(s) without a number - their ${left} sensor mark(s) are left out until they have one (applying again places them).`,
    );
  }
  const rejected = cables.filter((cable) => cable.rejected);
  if (rejected.length) {
    warnings.push(`${rejected.length} line(s) rejected - their sensor marks are left out.`);
  }
  const marks = orderedMarks(cables).length;
  if (marks > pointCount) {
    warnings.push(`${marks} sensor marks but ${pointCount} measure points - ${marks - pointCount} new measure point(s) are created for the marks beyond them.`);
  } else if (marks < pointCount) {
    warnings.push(`${pointCount} measure points but only ${marks} sensor marks - the ${pointCount - marks} highest number(s) keep their place.`);
  }
  if (result.marks_off_cable > 0) {
    warnings.push(`${result.marks_off_cable} sensor mark(s) lie on no MPLE line and are left out.`);
  }
  if (counted(cables).some((cable) => cable.inferred && !cable.numberEdited)) {
    warnings.push('Some numbers were inferred (label unreadable) - check them on the plan.');
  }
  if (counted(cables).some((cable) => !cable.head_known && cable.marks.length > 1 && !cable.reversed)) {
    warnings.push('Lines without a readable label have no known start - check their direction.');
  }
  return warnings;
};

/** The state of the Auto-Repair running in the background for an uploaded
 * mx-PEEL plan (measure_points/auto_order/status). */
export type AutoRepairStatus = {
  lageplan_id: number;
  state: 'queued' | 'running' | 'applied' | 'review' | 'failed' | null;
  message?: string;
  /** When the state was reached (ISO). */
  at?: string;
  placed?: { moved: number; created: number; kept: number } | null;
  result?: AutoOrderResult | null;
  /** Applied in the wizard: its edits and badges (a background run: none). */
  review?: AutoRepairApplied | null;
};

/** What a review was applied with, besides the analysis. */
export type AutoRepairApplied = { edits: CableEdits; created: number[] };

/** Still going - ask again. */
export const isRunning = (status: AutoRepairStatus | null) =>
  status?.state === 'queued' || status?.state === 'running';
