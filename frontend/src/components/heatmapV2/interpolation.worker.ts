/* Heatmap v2 worker: one job (interpolationJobs.ts) per worker - the raster,
 * the maxima or the cross validation - so the page stays responsive. */
import { runJob, type Job } from './interpolationJobs';

self.onmessage = (event: MessageEvent<Job>) => {
  try {
    const result = runJob(event.data, (n) => self.postMessage({ n }));
    const transfer = result.kind === 'grid' ? [result.grid.values.buffer, result.grid.mask.buffer] : [];
    (self as unknown as Worker).postMessage({ result }, transfer);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
