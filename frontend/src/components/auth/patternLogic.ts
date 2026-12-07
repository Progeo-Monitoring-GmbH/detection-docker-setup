/**
 * The login pattern's rules (backend helper/pattern_login.py): the points of
 * a 3x3 grid, numbered row by row from 0, connected in one stroke - every
 * point once, and a stroke never jumps over a point that is still free (it
 * takes that point along).
 */

export const GRID = 3;
export const POINT_COUNT = GRID * GRID;
/** The backend's minimum - the login page gets the real one from it. */
export const MIN_POINTS = 6;

/** The point a straight stroke from `first` to `second` crosses, if any. */
export const pointBetween = (first: number, second: number): number | null => {
  const rows = Math.floor(first / GRID) + Math.floor(second / GRID);
  const columns = (first % GRID) + (second % GRID);
  if (rows % 2 !== 0 || columns % 2 !== 0) {
    return null;
  }
  return (rows / 2) * GRID + columns / 2;
};

/**
 * `points` with `point` added - and before it the free point the stroke
 * crosses on its way. Unchanged when `point` is part of the pattern already.
 */
export const extendPattern = (points: number[], point: number): number[] => {
  if (point < 0 || point >= POINT_COUNT || points.includes(point)) {
    return points;
  }
  const last = points[points.length - 1];
  const crossed = last === undefined ? null : pointBetween(last, point);
  return crossed !== null && !points.includes(crossed)
    ? [...points, crossed, point]
    : [...points, point];
};

/** Centre of `point` on a square pad with sides of `size`. */
export const pointCentre = (point: number, size: number) => {
  const cell = size / GRID;
  return {
    x: ((point % GRID) + 0.5) * cell,
    y: (Math.floor(point / GRID) + 0.5) * cell,
  };
};

/**
 * The point under (x, y) on a pad with sides of `size`, null between the
 * points: only `reach` (share of a cell) around a centre counts, so a
 * diagonal stroke passes between two neighbours without picking them up.
 */
export const pointAt = (x: number, y: number, size: number, reach = 0.32): number | null => {
  if (size <= 0 || x < 0 || y < 0 || x >= size || y >= size) {
    return null;
  }
  const cell = size / GRID;
  const point = Math.floor(y / cell) * GRID + Math.floor(x / cell);
  const centre = pointCentre(point, size);
  return Math.hypot(x - centre.x, y - centre.y) <= cell * reach ? point : null;
};
