import { describe, expect, it } from 'vitest'
import {
  color,
  coverage,
  maxima,
  METHODS,
  model,
  normalized,
  raster,
  support,
  validate,
  type Calibration,
  type Site,
} from './potentialInterpolation'

// Spec 11.1: synthetic 3 × 3 grid, X and Y 0, 1, 2 m, X ascending first, then Y.
const grid = (value: (x: number, y: number) => number): Site[] => {
  const out: Site[] = []
  for (const x of [0, 1, 2]) for (const y of [0, 1, 2]) out.push({ x, y, value: value(x, y) })
  return out
}
const plane = grid((x, y) => 10 + 3 * x + 4 * y)
const build = (points: Site[], method: (typeof METHODS)[number]) => model(points, method, 0.001, 6)

describe('potentialInterpolation (reference acceptance 11.1)', () => {
  it('plane v = 10 + 3X + 4Y: all five methods give 17.5 at (0.5, 1.5)', () => {
    for (const method of METHODS) expect(Math.abs(build(plane, method).evaluate(0.5, 1.5) - 17.5)).toBeLessThan(1e-10)
  })

  it('plane: every method reproduces all nine sites', () => {
    for (const method of METHODS) {
      const fitted = build(plane, method)
      const worst = Math.max(...plane.map((p) => Math.abs(fitted.evaluate(p.x, p.y) - p.value)))
      expect(worst, method).toBeLessThan(1e-12)
    }
  })

  it('plane cross validation: 5 used, 4 outside, 0 failed, error below 1e-8', () => {
    const result = validate({ points: plane, lambda: 0.001, count: 6 })
    expect([result.used, result.outside, result.failed]).toEqual([5, 4, 0])
    for (const row of result.rows) expect(row.max, row.method).toBeLessThan(1e-8)
  })

  it('centre 100, others 0: exact except the smoothed RBF (≈ 98.72036)', () => {
    const spike = grid((x, y) => (x === 1 && y === 1 ? 100 : 0))
    for (const method of ['linear', 'cubic', 'natural', 'local'] as const)
      expect(Math.abs(build(spike, method).evaluate(1, 1) - 100), method).toBeLessThan(1e-10)
    expect(build(spike, 'smooth').evaluate(1, 1)).toBeCloseTo(98.72036, 4)
  })
})

describe('potentialInterpolation geometry and colour', () => {
  it('refuses collinear sites', () => {
    const line = [0, 1, 2, 3].map((x) => ({ x, y: x, value: x }))
    for (const method of METHODS) expect(() => build(line, method), method).toThrow()
  })

  it('leaves the gap between two separate squares empty (11.2 #05)', () => {
    const squares: Site[] = []
    for (const x0 of [0, 10]) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) squares.push({ x: x0 + dx, y: dy, value: 1 })
    const domain = support(squares)
    expect(domain.contains({ x: 5, y: 0.5 })).toBe(false)
    expect(domain.contains({ x: 0.5, y: 0.5 })).toBe(true)
    expect(domain.contains({ x: 10.5, y: 0.5 })).toBe(true)
  })

  it('colour stops and normalisation with power', () => {
    expect(color(0)).toEqual([96, 196, 59])
    expect(color(1 / 3)).toEqual([255, 230, 0])
    expect(color(2 / 3)).toEqual([255, 138, 0])
    expect(color(1)).toEqual([229, 43, 38])
    expect(normalized(5, 0, 10, 3)).toBeCloseTo(0.125, 12)
    expect(normalized(5, 3, 3, 3)).toBe(0)
  })

  it('coverage is 1 on a dense site and fades far away', () => {
    expect(coverage(plane, 1, 1, 1)).toBe(1)
    expect(coverage(plane, 6, 6, 1)).toBe(0)
  })

  it('rasters the plane over the calibrated plan and finds no maximum on it', () => {
    const k: Calibration = [0, 2, 0, 2]
    const job = { points: plane, k, view: { x: 0, y: 0, w: 602, h: 402 }, width: 60, height: 40 }
    const domain = support(plane)
    const cells = raster(job, build(plane, 'cubic'), domain)
    const filled = cells.mask.reduce((n, m) => n + (m ? 1 : 0), 0)
    expect(filled).toBeGreaterThan(2000)
    // The plane's top is in the corner (2, 2) - a mask edge, but no local maximum of the inner field.
    expect(cells.peak.value).toBeLessThanOrEqual(24 + 1e-9)
    expect(cells.peak.value).toBeGreaterThan(23)
    const spike = grid((x, y) => (x === 1 && y === 1 ? 100 : 0))
    const peaks = maxima(raster({ ...job, points: spike }, build(spike, 'cubic'), support(spike)), {
      points: spike,
      k,
      spacing: domain.spacing,
    })
    expect(peaks).toHaveLength(1)
    expect(Math.abs(peaks[0].x - 1)).toBeLessThan(0.05)
    expect(Math.abs(peaks[0].y - 1)).toBeLessThan(0.05)
  })
})
