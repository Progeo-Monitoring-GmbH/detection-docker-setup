/* Heatmap v2: the viewer's worker jobs (JobSlot, jobSlot.ts) - the raster of
 * the view and the maxima (useRaster), the cross validation
 * (useCrossValidation). A newer job ends the older one; unmounting ends all. */
import { useEffect, useRef, useState } from 'react';
import type { Limits } from './heatField';
import type { Settings } from './heatmapV2Settings';
import type { V2Plan } from './heatmapV2Types';
import type { GridResult } from './interpolationJobs';
import { JobSlot } from './jobSlot';
import type { Peak, Site, Validation, View } from './potentialInterpolation';

/** Raster widths: a quick preview, then the refined one after a moment of rest (spec 10.2). */
const PREVIEW_WIDTH = 301;
const REFINED_WIDTH = 602;
const REFINE_AFTER_MS = 260;

type RasterArgs = {
  surface: boolean;
  plan: V2Plan | null;
  view: View | null;
  /** The field on the main thread - none: no raster either. */
  field: object | null;
  sites: Site[];
  settings: Settings;
  playing: boolean;
  limits: Limits;
};

/** The raster of the view in the worker (a preview, then refined) and M1-M5 on the whole plan (fixed raster - zoom doesn't move them). */
export const useRaster = ({ surface, plan, view, field, sites, settings, playing, limits }: RasterArgs) => {
  const gridSlot = useRef(new JobSlot());
  const peakSlot = useRef(new JobSlot());
  const [grid, setGrid] = useState<GridResult | null>(null);
  const [gridError, setGridError] = useState<string | null>(null);
  useEffect(() => {
    const slot = gridSlot.current;
    if (!surface || !plan || !view || !field) {
      slot.cancel();
      setGrid(null);
      return undefined;
    }
    const job = (width: number) => ({
      kind: 'grid' as const,
      sites,
      method: settings.method,
      lambda: settings.lambda,
      count: settings.localCount,
      k: plan.calibration,
      view,
      width,
      height: Math.max(1, Math.round((width * view.h) / view.w)),
      plan: { w: plan.width, h: plan.height },
      fade: settings.fade,
      limits,
    });
    let cancelled = false;
    const run = (width: number) =>
      slot.run(job(width)).then(
        (result) => {
          if (!cancelled && result?.kind === 'grid') {
            setGrid(result);
            setGridError(null);
          }
        },
        (error: Error) => !cancelled && setGridError(error.message),
      );
    void run(PREVIEW_WIDTH);
    const refine = window.setTimeout(() => void run(REFINED_WIDTH), playing ? 1150 : REFINE_AFTER_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(refine);
    };
  }, [surface, plan, view, field, sites, settings.method, settings.lambda, settings.localCount, settings.fade, playing, limits]);

  const [peaks, setPeaks] = useState<Peak[] | null>(null);
  useEffect(() => {
    const slot = peakSlot.current;
    if (!settings.peaks || !surface || !plan || !field) {
      slot.cancel();
      setPeaks(null);
      return;
    }
    void slot
      .run({ kind: 'peaks', sites, method: settings.method, lambda: settings.lambda, count: settings.localCount, k: plan.calibration, plan: { w: plan.width, h: plan.height }, limits })
      .then((result) => result?.kind === 'peaks' && setPeaks(result.peaks), () => setPeaks(null));
  }, [settings.peaks, surface, plan, field, sites, settings.method, settings.lambda, settings.localCount, limits]);

  useEffect(() => {
    const slots = [gridSlot.current, peakSlot.current];
    return () => slots.forEach((slot) => slot.cancel());
  }, []);
  return { grid, gridError, peaks };
};

type CrossValidationArgs = {
  sites: Site[];
  settings: Settings;
  limits: Limits;
  /** Stops the animation when the validation starts. */
  setPlaying: (playing: boolean) => void;
};

/** The cross validation on request: its progress and result - dropped with another frame, method or exclusion. */
export const useCrossValidation = ({ sites, settings, limits, setPlaying }: CrossValidationArgs) => {
  const cvSlot = useRef(new JobSlot());
  const [validation, setValidation] = useState<{ result: Validation | null; progress: number; running: boolean } | null>(null);
  const validate = () => {
    setPlaying(false);
    setValidation({ result: null, progress: 0, running: true });
    void cvSlot.current
      .run({ kind: 'cv', sites, method: settings.method, lambda: settings.lambda, count: settings.localCount, limits }, (n) =>
        setValidation((current) => (current ? { ...current, progress: n } : current)),
      )
      .then(
        (result) => result?.kind === 'cv' && setValidation({ result: result.validation, progress: sites.length, running: false }),
        () => setValidation(null),
      );
  };
  const cancel = () => {
    cvSlot.current.cancel();
    setValidation(null);
  };
  // Another frame, method or exclusion: the comparison no longer applies.
  useEffect(() => {
    cvSlot.current.cancel();
    setValidation(null);
  }, [sites, settings.method, settings.lambda, settings.localCount, limits]);
  useEffect(() => {
    const slot = cvSlot.current;
    return () => slot.cancel();
  }, []);
  return { validation, validate, cancel };
};

export type CrossValidation = ReturnType<typeof useCrossValidation>;
