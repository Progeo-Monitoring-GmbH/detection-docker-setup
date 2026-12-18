/* Heatmap v2: runs the jobs of interpolationJobs.ts in a web worker
 * (interpolation.worker.ts) when there is one, else right here. Apart from
 * the jobs so the worker does not import the module that starts it. */
import { runJob, type Job, type JobResult } from './interpolationJobs';

/** A worker per running job: a newer job of the same slot ends the older one (terminate). */
export class JobSlot {
  private worker: Worker | null = null;
  private serial = 0;

  // fallow-ignore-next-line unused-class-member -- called through useRef(new JobSlot()) in useHeatmapV2Jobs.ts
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
