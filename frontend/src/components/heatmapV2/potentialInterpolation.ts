/* Heatmap v2: the interpolation core of the reference viewer
 * (legacyPro showHeatmap1.php, lines 870-1170, SHA-256 8914b8d0…), ported
 * one to one - same arithmetic, same tolerances, same error texts - so the
 * same input gives the same surface (spec section 5, acceptance tests 11.1).
 *
 * Coordinates are metres; values are interpolated before any colour
 * transform. No external libraries; pure functions, usable in a worker. */

export type Site = { x: number; y: number; value: number }
export type Point2 = { x: number; y: number }
export type Model = { hull: Point2[]; evaluate: (x: number, y: number) => number }
export type Method = 'linear' | 'cubic' | 'smooth' | 'natural' | 'local'
export const METHODS: Method[] = ['linear', 'cubic', 'smooth', 'natural', 'local']
export const LOCAL_COUNTS = [6, 12, 24] as const
export const DEFAULT_LAMBDA = 0.001
export const DEFAULT_LOCAL_COUNT = 12
/** The logical plan size of the reference: every raster and the maxima search refer to it. */
const PLAN_W = 602
const PLAN_H = 402

/** Calibration [X0, X1, Y0, Y1] in metres (koordsys.txt). */
export type Calibration = [number, number, number, number]
/** The visible part of the logical plan. */
export type View = { x: number; y: number; w: number; h: number }

export const clamp = (x: number) => Math.max(0, Math.min(1, x))
const cross = (a: Point2, b: Point2, c: Point2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)

export function hull<T extends Point2>(points: T[]): T[] {
  const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y)
  const lo: T[] = []
  const hi: T[] = []
  for (const v of p) {
    while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], v) <= 0) lo.pop()
    lo.push(v)
  }
  for (const v of p.slice().reverse()) {
    while (hi.length > 1 && cross(hi[hi.length - 2], hi[hi.length - 1], v) <= 0) hi.pop()
    hi.push(v)
  }
  return lo.slice(0, -1).concat(hi.slice(0, -1))
}

export function inside(p: Point2, h: Point2[]): boolean {
  return h.length >= 3 && h.every((a, i) => cross(a, h[(i + 1) % h.length], p) >= -1e-9)
}

function solve(a: Float64Array[], b: Float64Array): Float64Array {
  const n = b.length
  for (let k = 0; k < n; k++) {
    let pivot = k
    for (let i = k + 1; i < n; i++) if (Math.abs(a[i][k]) > Math.abs(a[pivot][k])) pivot = i
    if (Math.abs(a[pivot][k]) < 1e-13) throw Error('Messpunktgeometrie ist für eine flächige Interpolation ungeeignet.')
    ;[a[k], a[pivot]] = [a[pivot], a[k]]
    ;[b[k], b[pivot]] = [b[pivot], b[k]]
    for (let i = k + 1; i < n; i++) {
      const q = a[i][k] / a[k][k]
      for (let j = k + 1; j < n; j++) a[i][j] -= q * a[k][j]
      b[i] -= q * b[k]
    }
  }
  const x = new Float64Array(n)
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i]
    for (let j = i + 1; j < n; j++) s -= a[i][j] * x[j]
    x[i] = s / a[i][i]
  }
  return x
}

function frame(points: Site[]) {
  const x0 = Math.min(...points.map((p) => p.x))
  const y0 = Math.min(...points.map((p) => p.y))
  const scale = Math.max(...points.map((p) => p.x - x0), ...points.map((p) => p.y - y0))
  return { x0, y0, scale }
}

/** Global cubic RBF r³ with affine tail; `smoothing` = λ on the radial diagonal. */
export function fit(points: Site[], smoothing = 0): Model {
  if (points.length < 3) throw Error('Mindestens drei nicht kollineare Messpunkte erforderlich.')
  const h = hull(points)
  if (h.length < 3) throw Error('Die Messpunkte liegen auf einer Linie.')
  const { x0, y0, scale } = frame(points)
  const p = points.map((v) => ({ x: (v.x - x0) / scale, y: (v.y - y0) / scale, value: v.value }))
  const n = p.length
  const a = Array.from({ length: n + 3 }, () => new Float64Array(n + 3))
  const b = new Float64Array(n + 3)
  for (let i = 0; i < n; i++) {
    b[i] = p[i].value
    for (let j = 0; j < n; j++) a[i][j] = Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y) ** 3
    // Dimensionless lambda: distances already use the uniform metric scaling.
    a[i][i] += smoothing
    a[i][n] = a[n][i] = 1
    a[i][n + 1] = a[n + 1][i] = p[i].x
    a[i][n + 2] = a[n + 2][i] = p[i].y
  }
  const c = solve(a, b)
  return {
    hull: h,
    evaluate(x, y) {
      x = (x - x0) / scale
      y = (y - y0) / scale
      let v = c[n] + c[n + 1] * x + c[n + 2] * y
      for (let i = 0; i < n; i++) {
        const dx = x - p[i].x
        const dy = y - p[i].y
        const r2 = dx * dx + dy * dy
        v += c[i] * r2 * Math.sqrt(r2)
      }
      return v
    },
  }
}

type Blend = (t: number[], u: number, v: number, w: number, x: number, y: number) => number

/** Whether v lies in (or on) the circumcircle of the counter-clockwise triangle a, b, c. */
function inCircumcircle(a: Point2, b: Point2, c: Point2, v: Point2): boolean {
  const ax = a.x - v.x
  const ay = a.y - v.y
  const bx = b.x - v.x
  const by = b.y - v.y
  const cx = c.x - v.x
  const cy = c.y - v.y
  const det =
    (ax * ax + ay * ay) * (bx * cy - by * cx) - (bx * bx + by * by) * (ax * cy - ay * cx) + (cx * cx + cy * cy) * (ax * by - ay * bx)
  return det >= -1e-14
}

/** Adds the edge a-b to the cavity's boundary - or drops it when a second removed triangle shares it. */
function toggleEdge(edges: Map<string, [number, number]>, a: number, b: number) {
  const key = Math.min(a, b) + ',' + Math.max(a, b)
  if (edges.has(key)) edges.delete(key)
  else edges.set(key, [a, b])
}

/** Bowyer-Watson step: the triangles whose circumcircle holds p[i] give way to a fan from p[i] to their cavity's boundary. */
function insertSite(triangles: number[][], p: Point2[], i: number): number[][] {
  const edges = new Map<string, [number, number]>()
  const remaining: number[][] = []
  for (const t of triangles) {
    if (!inCircumcircle(p[t[0]], p[t[1]], p[t[2]], p[i])) {
      remaining.push(t)
      continue
    }
    for (let j = 0; j < 3; j++) toggleEdge(edges, t[j], t[(j + 1) % 3])
  }
  for (const [a, b] of edges.values()) {
    const area = cross(p[a], p[b], p[i])
    if (Math.abs(area) > 1e-14) remaining.push(area > 0 ? [a, b, i] : [b, a, i])
  }
  return remaining
}

/** Delaunay triangles of p[0..n) - p[n..n+2] is the super triangle, its corners are left out. */
function delaunay(p: Point2[], n: number): number[][] {
  let triangles = [[n, n + 1, n + 2]]
  for (let i = 0; i < n; i++) triangles = insertSite(triangles, p, i)
  return triangles.filter((t) => t.every((i) => i < n))
}

/** Delaunay (Bowyer-Watson), then barycentric linear interpolation - or `blend` per triangle. */
function fitLinear(points: Site[], blend?: Blend): Model {
  const h = hull(points)
  if (h.length < 3) throw Error('Mindestens drei nicht kollineare Messpunkte erforderlich.')
  const { x0, y0, scale } = frame(points)
  const p: { x: number; y: number; value?: number }[] = points.map((v) => ({
    x: (v.x - x0) / scale,
    y: (v.y - y0) / scale,
    value: v.value,
  }))
  const n = p.length
  p.push({ x: -4096, y: -2048 }, { x: 4096, y: -2048 }, { x: 0, y: 4096 })
  const triangles = delaunay(p, n)
  if (!triangles.length) throw Error('Keine gültige Dreieckszerlegung möglich.')
  return {
    hull: h,
    evaluate(x, y) {
      const v = { x: (x - x0) / scale, y: (y - y0) / scale }
      for (const t of triangles) {
        const a = p[t[0]]
        const b = p[t[1]]
        const c = p[t[2]]
        const area = cross(a, b, c)
        const u = cross(v, b, c) / area
        const w = cross(a, v, c) / area
        const z = 1 - u - w
        if (u >= -1e-10 && w >= -1e-10 && z >= -1e-10)
          return blend ? blend(t, u, w, z, x, y) : u * a.value! + w * b.value! + z * c.value!
      }
      return NaN // No extrapolation outside the triangulated hull.
    },
  }
}

export function normalized(value: number, min: number, max: number, power: number): number {
  return max > min ? clamp((value - min) / (max - min)) ** power : 0
}

const STOPS = [
  [0, 96, 196, 59],
  [1 / 3, 255, 230, 0],
  [2 / 3, 255, 138, 0],
  [1, 229, 43, 38],
]

/** Green #60C43B -> yellow #FFE600 -> orange #FF8A00 -> red #E52B26, linear in RGB. */
export function color(t: number): [number, number, number] {
  t = clamp(t)
  const i = Math.min(2, Math.floor(t * 3))
  const a = STOPS[i]
  const b = STOPS[i + 1]
  const f = (t - a[0]) / (b[0] - a[0])
  return [1, 2, 3].map((k) => Math.round(a[k] + f * (b[k] - a[k]))) as [number, number, number]
}

type Support = { spacing: number; contains: (p: Point2) => boolean }

/** Local neighbour hulls (radius 2.5·s, s = mean nearest distance) - the surface's area. */
export function support(points: Point2[]): Support {
  const nearest = points.map((p, i) =>
    Math.min(...points.map((q, j) => (i === j ? Infinity : Math.hypot(p.x - q.x, p.y - q.y)))),
  )
  const spacing = nearest.reduce((a, b) => a + b, 0) / nearest.length
  const limit = 2.5 * spacing
  const patches: { boundary: Point2[]; xmin: number; xmax: number; ymin: number; ymax: number }[] = []
  for (let i = 0; i < points.length; i++) {
    const center = points[i]
    const neighbours = points.filter((p) => Math.hypot(p.x - center.x, p.y - center.y) <= limit * (1 + 1e-9))
    const boundary = hull(neighbours)
    if (boundary.length >= 3)
      patches.push({
        boundary,
        xmin: Math.min(...boundary.map((p) => p.x)),
        xmax: Math.max(...boundary.map((p) => p.x)),
        ymin: Math.min(...boundary.map((p) => p.y)),
        ymax: Math.max(...boundary.map((p) => p.y)),
      })
  }
  return {
    spacing,
    contains(p) {
      return patches.some(
        (h) =>
          p.x >= h.xmin - 1e-9 && p.x <= h.xmax + 1e-9 && p.y >= h.ymin - 1e-9 && p.y <= h.ymax + 1e-9 && inside(p, h.boundary),
      )
    },
  }
}

type Half = { a: number; b: number; c: number; value: number }

/** The part of `poly` with a·x + b·y <= c. */
function clipPolygon(poly: Point2[], a: number, b: number, c: number): Point2[] {
  let prev = poly[poly.length - 1]
  let s = a * prev.x + b * prev.y - c
  const out: Point2[] = []
  for (const v of poly) {
    const t = a * v.x + b * v.y - c
    if (s > 0 !== t > 0) {
      const f = s / (s - t)
      out.push({ x: prev.x + f * (v.x - prev.x), y: prev.y + f * (v.y - prev.y) })
    }
    if (t <= 0) out.push(v)
    s = t
    prev = v
  }
  return out
}

function polygonArea(poly: Point2[]): number {
  let sum = 0
  for (let i = 2; i < poly.length; i++) sum += cross(poly[0], poly[i - 1], poly[i])
  return Math.abs(sum)
}

/** `q` on the hull edge a-b: the value between the two enclosing sites on it (a site's own at one) - else undefined. */
function alongEdge(q: Point2, a: Point2, b: Point2, points: Site[], scale: number): number | undefined {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (Math.abs(cross(a, b, q)) > 1e-11 * scale * len) return undefined
  let lo = -Infinity
  let hi = Infinity
  let u: number | undefined
  let v: number | undefined
  for (const p of points) {
    if (Math.abs(cross(a, b, p)) > 1e-11 * scale * len) continue
    const t = ((p.x - q.x) * dx + (p.y - q.y) * dy) / len
    if (Math.abs(t) < 1e-11 * scale) return p.value
    if (t < 0 && t > lo) {
      lo = t
      u = p.value
    }
    if (t > 0 && t < hi) {
      hi = t
      v = p.value
    }
  }
  return u !== undefined && v !== undefined ? (u * hi - v * lo) / (hi - lo) : undefined
}

/**
 * The Voronoi cell of (x, y) inserted among `nearest` (sorted by distance)
 * and the bisectors that cut it - or the value of a site at (x, y).
 */
function insertedCell(x: number, y: number, nearest: { p: Site; d: number }[], side: number): { cell: Point2[]; candidates: Half[] } | { value: number } {
  let cell: Point2[] = [
    { x: -1e5, y: -1e5 },
    { x: 1e5, y: -1e5 },
    { x: 1e5, y: 1e5 },
    { x: -1e5, y: 1e5 },
  ]
  const candidates: Half[] = []
  let limit = Infinity
  for (const { p, d } of nearest) {
    if (d > limit) break
    const a = p.x - x
    const b = p.y - y
    const c = (a * a + b * b) / 2
    if (c < 1e-24) return { value: p.value }
    if (!cell.some((v) => a * v.x + b * v.y > c)) continue
    candidates.push({ a, b, c, value: p.value })
    cell = clipPolygon(cell, a, b, c)
    let r2 = 0
    for (const v of cell) r2 = Math.max(r2, v.x * v.x + v.y * v.y)
    limit = 2 * Math.sqrt(r2) + 1 / (side * Math.SQRT2)
  }
  return { cell, candidates }
}

/** Sibson: the candidates' values weighted by the part of the inserted cell each one gives up. */
function sibson(cell: Point2[], candidates: Half[]): number {
  let total = 0
  let sum = 0
  for (const p of candidates) {
    let part = cell
    for (const r of candidates) {
      if (r === p) continue
      part = clipPolygon(part, r.a - p.a, r.b - p.b, r.c - p.c)
      if (part.length < 3) break
    }
    const w = polygonArea(part)
    sum += p.value * w
    total += w
  }
  return total > 0 ? sum / total : NaN
}

/** Natural neighbour (Sibson): the inserted Voronoi cell intersected with the original cells. */
function fitNatural(points: Site[]): Model {
  const h = hull(points)
  if (h.length < 3) throw Error('Mindestens drei nicht kollineare Messpunkte erforderlich.')
  const x0 = Math.min(...points.map((p) => p.x))
  const y0 = Math.min(...points.map((p) => p.y))
  const scale = Math.max(...points.map((p) => Math.max(p.x - x0, p.y - y0)))
  const sites = points.map((p) => ({ x: (p.x - x0) / scale, y: (p.y - y0) / scale, value: p.value }))
  const bins = new Map<number, { p: Site; d: number }[]>()
  const side = Math.min(48, Math.ceil(Math.sqrt(points.length)))
  // The sites by distance from the centre of bin (i, j) - computed once per bin.
  const nearest = (i: number, j: number) => {
    const key = j * (side + 2) + i
    if (!bins.has(key)) {
      const cx = (i + 0.5) / side
      const cy = (j + 0.5) / side
      bins.set(key, sites.map((p) => ({ p, d: Math.hypot(p.x - cx, p.y - cy) })).sort((a, b) => a.d - b.d))
    }
    return bins.get(key)!
  }
  return {
    hull: h,
    evaluate(x, y) {
      const q = { x, y }
      if (!inside(q, h)) return NaN
      x = (x - x0) / scale
      y = (y - y0) / scale
      // Hull edges have an unbounded cell: use the two enclosing edge sites.
      for (let i = 0; i < h.length; i++) {
        const value = alongEdge(q, h[i], h[(i + 1) % h.length], points, scale)
        if (value !== undefined) return value
      }
      const inserted = insertedCell(x, y, nearest(Math.floor(x * side), Math.floor(y * side)), side)
      return 'value' in inserted ? inserted.value : sibson(inserted.cell, inserted.candidates)
    },
  }
}

/** Per triangle corner a cubic RBF of its `count` nearest sites, blended barycentrically. */
function fitLocal(points: Site[], count: number): Model {
  if (points.length <= count) return fit(points)
  const models = new Map<number, Model>()
  const local = (i: number) => {
    if (!models.has(i)) {
      const p = points[i]
      const dist = (q: Site) => (q.x - p.x) ** 2 + (q.y - p.y) ** 2
      const sorted = points.slice().sort((a, b) => dist(a) - dist(b))
      const neighbours = sorted.slice(0, count)
      if (hull(neighbours).length < 3) {
        const extra = sorted.slice(count).find((q) => cross(neighbours[0], neighbours[1], q) !== 0)
        if (extra) neighbours[count - 1] = extra
      }
      models.set(i, fit(neighbours))
    }
    return models.get(i)!
  }
  return fitLinear(
    points,
    (t, u, v, w, x, y) => u * local(t[0]).evaluate(x, y) + v * local(t[1]).evaluate(x, y) + w * local(t[2]).evaluate(x, y),
  )
}

export function model(points: Site[], method: Method, lambda = DEFAULT_LAMBDA, count = DEFAULT_LOCAL_COUNT): Model {
  switch (method) {
    case 'natural':
      return fitNatural(points)
    case 'linear':
      return fitLinear(points)
    case 'local':
      return fitLocal(points, count)
    default:
      return fit(points, method === 'smooth' ? lambda : 0)
  }
}

/** Sampling density 0..1 from the nearest and third-nearest site - only fades the surface. */
export function coverage(points: Point2[], x: number, y: number, spacing: number): number {
  let a = Infinity
  let b = Infinity
  let c = Infinity
  for (const p of points) {
    const d = (x - p.x) ** 2 + (y - p.y) ** 2
    if (d < a) {
      c = b
      b = a
      a = d
    } else if (d < b) {
      c = b
      b = d
    } else if (d < c) c = d
  }
  return clamp(1 - (0.65 * Math.sqrt(a) + 0.35 * Math.sqrt(c) - 0.5 * spacing) / (1.5 * spacing))
}

/** A raster's cells: `view` of the plan at `width` × `height`. */
export type RasterView = {
  k: Calibration
  view: View
  width: number
  height: number
  /** The logical plan the view refers to (default the reference's 602 × 402). */
  plan?: { w: number; h: number }
}
type RasterJob = RasterView & {
  points: Site[]
  fade?: boolean
}
export type Grid = {
  values: Float64Array
  mask: Uint8Array
  peak: { value: number; x: number; y: number }
  width: number
  height: number
}

/** `cell(x, y)` at the cell centres of `job.view` (metres); null leaves the cell out (mask 0). */
export function rasterCells(job: RasterView, cell: (x: number, y: number) => { value: number; mask: number } | null): Grid {
  const { k, view, width, height } = job
  const planW = job.plan?.w ?? PLAN_W
  const planH = job.plan?.h ?? PLAN_H
  const values = new Float64Array(width * height)
  const mask = new Uint8Array(width * height)
  let peak = { value: -Infinity, x: 0, y: 0 }
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const x = k[0] + ((view.x + ((i + 0.5) * view.w) / width) / planW) * (k[1] - k[0])
      const y = k[3] - ((view.y + ((j + 0.5) * view.h) / height) / planH) * (k[3] - k[2])
      const hit = cell(x, y)
      if (!hit) continue
      const idx = j * width + i
      values[idx] = hit.value
      mask[idx] = hit.mask
      if (hit.value > peak.value) peak = { value: hit.value, x, y }
    }
  return { values, mask, peak, width, height }
}

/** Model values at the cell centres of `view`; mask 0 outside hull ∩ support, else 210 (or faded 55..210). */
export function raster(job: RasterJob, fitted: Model, domain: Support): Grid {
  const { points, fade } = job
  return rasterCells(job, (x, y) => {
    const q = { x, y }
    if (!inside(q, fitted.hull) || !domain.contains(q)) return null
    const value = fitted.evaluate(x, y)
    if (!Number.isFinite(value)) throw Error('Interpolation liefert keinen gültigen Wert.')
    return { value, mask: fade ? Math.round(55 + 155 * coverage(points, x, y, domain.spacing)) : 210 }
  })
}

export type Peak = { x: number; y: number; value: number; edge: boolean }

type Plateau = { cells: number[]; top: boolean; lower: boolean; edge: boolean }

/** Whether the cell column x, row y lies on the raster. */
const inRaster = (grid: Grid, x: number, y: number) => x >= 0 && x < grid.width && y >= 0 && y < grid.height

/**
 * The plateau of cell i - its 8-connected cells within `tol` of its value,
 * marked in `seen` - and whether no neighbour is higher (top), one is lower,
 * and it touches the raster's or the mask's edge.
 */
function plateauAt(grid: Grid, i: number, tol: number, seen: Uint8Array): Plateau {
  const { width: w, values: v, mask } = grid
  const cells = [i]
  seen[i] = 1
  let top = true
  let lower = false
  let edge = false
  for (let j = 0; j < cells.length; j++) {
    const z = cells[j]
    const x = z % w
    const y = Math.floor(z / w)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const t = z + dy * w + dx
        if (!inRaster(grid, x + dx, y + dy) || !mask[t]) edge = true
        else if (v[t] > v[i] + tol) top = false
        else if (v[t] < v[i] - tol) lower = true
        else if (!seen[t]) {
          seen[t] = 1
          cells.push(t)
        }
      }
  }
  return { cells, top, lower, edge }
}

/** The highest peaks first, each at least `distance` from those kept - at most five. */
function spreadPeaks(list: Peak[], distance: number): Peak[] {
  const best: Peak[] = []
  for (const p of list.sort((a, b) => b.value - a.value)) {
    if (best.every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= distance)) best.push(p)
    if (best.length === 5) break
  }
  return best
}

/** Up to five local raster maxima (plateaus), at least 0.5·spacing apart, highest first. */
export function maxima(grid: Grid, job: { points: Site[]; k: Calibration; spacing: number }): Peak[] {
  const { width: w, height: h, values: v, mask } = grid
  const { points, k } = job
  const tol = 1e-10 * Math.max(1, ...points.map((p) => Math.abs(p.value)))
  const list: Peak[] = []
  const seen = new Uint8Array(v.length)
  for (let i = 0; i < v.length; i++) {
    if (!mask[i] || seen[i]) continue
    const plateau = plateauAt(grid, i, tol, seen)
    if (!plateau.top || !plateau.lower) continue
    // The plateau's middle cell (in fill order) stands for it.
    const z = plateau.cells[Math.floor(plateau.cells.length / 2)]
    list.push({
      x: k[0] + (((z % w) + 0.5) / w) * (k[1] - k[0]),
      y: k[3] - ((Math.floor(z / w) + 0.5) / h) * (k[3] - k[2]),
      value: v[z],
      edge: plateau.edge,
    })
  }
  return spreadPeaks(list, job.spacing * 0.5)
}

export type ValidationRow = { method: Method; sum: number; max: number }
export type Validation = { rows: ValidationRow[]; used: number; outside: number; failed: number }

/** Adds every method's error at `test` (fitted on `train`) to `rows`; false if a method fails there. */
export function scoreHoldout(rows: ValidationRow[], train: Site[], test: Site, lambda?: number, count?: number): boolean {
  try {
    const errors = METHODS.map((m) => Math.abs(model(train, m, lambda, count).evaluate(test.x, test.y) - test.value))
    if (!errors.every(Number.isFinite)) return false
    rows.forEach((row, j) => {
      row.sum += errors[j]
      row.max = Math.max(row.max, errors[j])
    })
    return true
  } catch {
    return false
  }
}

/** Leave-one-out cross validation of all five methods (spec 7.2). */
export function validate(
  job: { points: Site[]; lambda?: number; count?: number },
  progress: (i: number) => void = () => {},
): Validation {
  const { points, lambda, count } = job
  const rows: ValidationRow[] = METHODS.map((method) => ({ method, sum: 0, max: 0 }))
  let used = 0
  let outside = 0
  let failed = 0
  for (let i = 0; i < points.length; i++) {
    if (i % 5 === 0) progress(i)
    const test = points[i]
    const train = points.filter((_, j) => j !== i)
    if (!inside(test, hull(train)) || !support(train).contains(test)) {
      outside++
      continue
    }
    if (scoreHoldout(rows, train, test, lambda, count)) used++
    else failed++
  }
  return { rows, used, outside, failed }
}
