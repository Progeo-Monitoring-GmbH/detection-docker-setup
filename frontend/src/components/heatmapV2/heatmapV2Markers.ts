/**
 * On-site markers of heatmap v2 (spec 9): reference points B with turnable
 * local axes, suspected spots V and their dimensions. Everything here is in
 * metres of the project's coordinate system - angles and lengths do not
 * depend on the screen's scale. The markers live in the open viewer only.
 */
import { dimensionText, localDelta } from './heatmapV2Model';

export type Point = { x: number; y: number };

export type Reference = {
  id: number;
  name: string;
  x: number;
  y: number;
  /** Degrees, counter-clockwise from the project's positive X axis. */
  angle: number;
  locked: boolean;
  axes: boolean;
};

export type Suspect = {
  id: number;
  name: string;
  x: number;
  y: number;
  /** The reference its dimensions start from - null: without dimensions. */
  ref: number | null;
};

/** A label moved by hand: offset in image pixels from its automatic place. */
export type Offset = { dx: number; dy: number };

export type Markers = {
  refs: Reference[];
  suspects: Suspect[];
  active: number | null;
  offsets: Record<string, Offset>;
};

export const EMPTY_MARKERS: Markers = { refs: [], suspects: [], active: null, offsets: {} };

export const referenceLabel = (ref: Reference) => ref.name || `B${ref.id}`;
export const suspectLabel = (suspect: Suspect) => suspect.name || `V${suspect.id}`;

const nextId = (items: { id: number }[]) => items.reduce((max, item) => Math.max(max, item.id), 0) + 1;

/** An angle in (-180°, 180°]. */
export const normalAngle = (deg: number) => {
  const a = ((((deg + 180) % 360) + 360) % 360) - 180;
  return a === -180 ? 180 : a;
};

/** The angle of the line from `base` to `target`; Shift snaps it to 5°. */
export const angleTowards = (base: Point, target: Point, snap: boolean) => {
  const deg = (Math.atan2(target.y - base.y, target.x - base.x) * 180) / Math.PI;
  return normalAngle(snap ? Math.round(deg / 5) * 5 : deg);
};

// -- actions -------------------------------------------------------------------

/** A new reference point becomes the active one. */
export const addReference = (markers: Markers, at: Point, name: string): Markers => {
  const id = nextId(markers.refs);
  return {
    ...markers,
    refs: [...markers.refs, { id, name: name.trim(), x: at.x, y: at.y, angle: 0, locked: false, axes: true }],
    active: id,
  };
};

export const addSuspect = (markers: Markers, at: Point, name: string, ref: number | null): Markers => ({
  ...markers,
  suspects: [...markers.suspects, { id: nextId(markers.suspects), name: name.trim(), x: at.x, y: at.y, ref }],
});

/** Moving a reference keeps its suspected spots where they are. */
export const moveReference = (markers: Markers, id: number, at: Point): Markers => ({
  ...markers,
  refs: markers.refs.map((ref) => (ref.id === id ? { ...ref, x: at.x, y: at.y } : ref)),
});

export const moveSuspect = (markers: Markers, id: number, at: Point): Markers => ({
  ...markers,
  suspects: markers.suspects.map((suspect) => (suspect.id === id ? { ...suspect, x: at.x, y: at.y } : suspect)),
});

export const updateReference = (markers: Markers, id: number, patch: Partial<Omit<Reference, 'id'>>): Markers => ({
  ...markers,
  refs: markers.refs.map((ref) =>
    ref.id !== id
      ? ref
      : {
          ...ref,
          ...patch,
          ...(patch.name != null ? { name: patch.name.trim() } : {}),
          ...(patch.angle != null ? { angle: normalAngle(patch.angle) } : {}),
        },
  ),
});

export const updateSuspect = (markers: Markers, id: number, patch: Partial<Omit<Suspect, 'id'>>): Markers => ({
  ...markers,
  suspects: markers.suspects.map((suspect) =>
    suspect.id !== id ? suspect : { ...suspect, ...patch, ...(patch.name != null ? { name: patch.name.trim() } : {}) },
  ),
});

/** Drop the hand-made offsets of one marker's labels and dimensions. */
const withoutOffsets = (offsets: Record<string, Offset>, prefix: string) =>
  Object.fromEntries(Object.entries(offsets).filter(([key]) => !key.startsWith(prefix)));

/** Removing a reference keeps its suspected spots, without dimensions. */
export const removeReference = (markers: Markers, id: number): Markers => {
  const refs = markers.refs.filter((ref) => ref.id !== id);
  const orphans = new Set(markers.suspects.filter((s) => s.ref === id).map((s) => s.id));
  let offsets = withoutOffsets(markers.offsets, `B${id}:`);
  for (const suspect of orphans) offsets = withoutOffsets(offsets, `D${suspect}:`);
  return {
    refs,
    suspects: markers.suspects.map((s) => (s.ref === id ? { ...s, ref: null } : s)),
    active: markers.active === id ? (refs[refs.length - 1]?.id ?? null) : markers.active,
    offsets,
  };
};

export const removeSuspect = (markers: Markers, id: number): Markers => ({
  ...markers,
  suspects: markers.suspects.filter((s) => s.id !== id),
  offsets: withoutOffsets(withoutOffsets(markers.offsets, `V${id}:`), `D${id}:`),
});

/** Dimension a suspected spot from another reference (or none). */
export const assignSuspect = (markers: Markers, id: number, ref: number | null): Markers => ({
  ...updateSuspect(markers, id, { ref }),
  offsets: withoutOffsets(markers.offsets, `D${id}:`),
});

export const usersOf = (markers: Markers, ref: number) => markers.suspects.filter((s) => s.ref === ref).length;

// -- dimensions ------------------------------------------------------------------

export type Dimension = {
  key: string;
  suspect: number;
  axis: 'x' | 'y';
  /** The measured stretch (metres). */
  from: Point;
  to: Point;
  /** Unit vector (metres) from the stretch to its dimension line. */
  normal: Point;
  length: number;
  text: string;
};

/** The two axes of a reference (metres). */
export const axesOf = (angleDeg: number) => {
  const t = (angleDeg * Math.PI) / 180;
  return { ex: { x: Math.cos(t), y: Math.sin(t) }, ey: { x: -Math.sin(t), y: Math.cos(t) } };
};

/**
 * The dimensions of every suspected spot that has a reference: first along
 * the reference's X axis to the foot point, then along Y to the spot.
 * Lengths are positive; stretches that show as 0.00 m are left out.
 */
export const dimensionsOf = (markers: Markers): Dimension[] => {
  const refs = new Map(markers.refs.map((ref) => [ref.id, ref]));
  const out: Dimension[] = [];
  for (const suspect of markers.suspects) {
    const ref = suspect.ref == null ? undefined : refs.get(suspect.ref);
    if (!ref) continue;
    const local = localDelta(ref, suspect, ref.angle);
    const { ex, ey } = axesOf(ref.angle);
    const foot = { x: ref.x + local.x * ex.x, y: ref.y + local.x * ex.y };
    const label = suspectLabel(suspect);
    // The X line on the side away from the spot, the Y line away from the reference.
    const sx = local.y > 0 ? -1 : 1;
    const sy = local.x < 0 ? -1 : 1;
    const parts: [Dimension['axis'], Point, Point, Point, number][] = [
      ['x', ref, foot, { x: sx * ey.x, y: sx * ey.y }, local.x],
      ['y', foot, suspect, { x: sy * ex.x, y: sy * ex.y }, local.y],
    ];
    for (const [axis, from, to, normal, length] of parts) {
      const text = dimensionText(length);
      if (Number(text) === 0) continue;
      out.push({
        key: `D${suspect.id}:${axis}`,
        suspect: suspect.id,
        axis,
        from: { x: from.x, y: from.y },
        to: { x: to.x, y: to.y },
        normal,
        length: Math.abs(length),
        text: `${label}: ${text} m`,
      });
    }
  }
  return out;
};

// -- label layout ----------------------------------------------------------------

export type Box = { x: number; y: number; w: number; h: number };

/** A label to place: its size and the centres to try, best first (image pixels). */
export type LabelRequest = { key: string; w: number; h: number; candidates: Point[] };

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The approximate width of a text line, with a little air on both sides. */
export const textWidth = (text: string, fontSize: number) => text.length * fontSize * 0.6 + fontSize;

const inside = (box: Box, bounds: Box) =>
  box.x >= bounds.x && box.y >= bounds.y && box.x + box.w <= bounds.x + bounds.w && box.y + box.h <= bounds.y + bounds.h;

/**
 * Place labels greedily: each takes its first candidate whose box lies in
 * `bounds` (the visible part) and covers no label placed before nor an
 * obstacle; failing that the first one in bounds, then the first.
 * Returns the centre of every label.
 */
export const placeLabels = (requests: LabelRequest[], obstacles: Box[] = [], bounds?: Box): Map<string, Point> => {
  const taken = [...obstacles];
  const out = new Map<string, Point>();
  for (const request of requests) {
    const boxOf = (c: Point): Box => ({ x: c.x - request.w / 2, y: c.y - request.h / 2, w: request.w, h: request.h });
    const shown = bounds ? request.candidates.filter((c) => inside(boxOf(c), bounds)) : request.candidates;
    const free = shown.find((c) => !taken.some((box) => overlaps(box, boxOf(c))));
    const centre = free ?? shown[0] ?? request.candidates[0];
    if (!centre) continue;
    taken.push(boxOf(centre));
    out.set(request.key, centre);
  }
  return out;
};
