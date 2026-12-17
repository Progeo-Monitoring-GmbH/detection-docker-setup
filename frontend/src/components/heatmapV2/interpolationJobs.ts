/* Heatmap v2: the expensive work - the raster of the visible part, the
 * maxima on the whole plan, the cross validation - as jobs, run in a web
 * worker (interpolation.worker.ts) when there is one, else right here. */
import { NO_LIMITS, buildField, rasterField, validateGroups, type FieldNotes, type Limits } from './heatField';
import {
  maxima,
  type Calibration,
  type Grid,
  type Method,
  type Peak,
  type Site,
  type Validation,
  type View,
} from './potentialInterpolation';

/** `limits`: the plan's heat limitations in metres (heatField.ts) - they bound the field. */
type Base = { sites: Site[]; method: Method; lambda: number; count: number; limits?: Limits };
export type GridJob = Base & {
  kind: 'grid';
  k: Calibration;
  view: View;
  width: number;
  height: number;
  plan: { w: number; h: number };
  fade: boolean;
};
export type PeaksJob = Base & { kind: 'peaks'; k: Calibration; plan: { w: number; h: number } };
export type CvJob = Base & { kind: 'cv' };
export type Job = GridJob | PeaksJob | CvJob;

export type GridResult = { kind: 'grid'; grid: Grid; spacing: number; notes: FieldNotes };
export type PeaksResult = { kind: 'peaks'; peaks: Peak[] };
export type CvResult = { kind: 'cv'; validation: Validation };
export type JobResult = GridResult | PeaksResult | CvResult;

/** The maxima's fixed raster: the whole plan at 602 cells across (spec 7.1). */
export const PEAK_RASTER_WIDTH = 602;

export const runJob = (job: Job, progress: (n: number) => void = () => {}): JobResult => {
  const fit = { method: job.method, lambda: job.lambda, count: job.count };
  const field = buildField(job.sites, fit, job.limits ?? NO_LIMITS);
  if (job.kind === 'cv') {
    return { kind: 'cv', validation: validateGroups(field.groups, { lambda: job.lambda, count: job.count }, progress) };
  }
  if (job.kind === 'grid') {
    const grid = rasterField(
      { k: job.k, view: job.view, width: job.width, height: job.height, plan: job.plan, fade: job.fade },
      field,
    );
    return { kind: 'grid', grid, spacing: field.spacing, notes: field.notes };
  }
  const width = PEAK_RASTER_WIDTH;
  const height = Math.max(1, Math.round((PEAK_RASTER_WIDTH * job.plan.h) / job.plan.w));
  const grid = rasterField({ k: job.k, view: { x: 0, y: 0, w: job.plan.w, h: job.plan.h }, width, height, plan: job.plan }, field);
  return { kind: 'peaks', peaks: maxima(grid, { points: job.sites, k: job.k, spacing: field.spacing }) };
};

/** A worker per running job: a newer job of the same slot ends the older one (terminate). */
export class JobSlot {
  private worker: Worker | null = null;
  private serial = 0;

  run(job: Job, progress?: (n: number) => void): Promise<JobResult | null> {
    this.cancel();
    const serial = ++this.serial;
    if (typeof Worker === 'undefined') {
      // No worker (tests, old browsers): synchronous, after the current render.
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (serial !== this.serial) {
            resolve(null);
            return;
          }
          try {
            resolve(runJob(job, progress));
          } catch (error) {
            reject(error);
          }
        }, 0);
      });
    }
    const worker = new Worker(new URL('./interpolation.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    return new Promise((resolve, reject) => {
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as { n?: number; result?: JobResult; error?: string };
        if (data.n != null) {
          progress?.(data.n);
          return;
        }
        this.finish(worker);
        if (serial !== this.serial) resolve(null);
        else if (data.error) reject(new Error(data.error));
        else resolve(data.result ?? null);
      };
      worker.onerror = (event) => {
        this.finish(worker);
        reject(new Error(event.message || 'worker failed'));
      };
      worker.postMessage(job);
    });
  }

  cancel() {
    this.serial++;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private finish(worker: Worker) {
    worker.terminate();
    if (this.worker === worker) this.worker = null;
  }
}
