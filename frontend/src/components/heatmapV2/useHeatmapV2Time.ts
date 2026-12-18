/* Heatmap v2: the time of the viewer - what the time controls ask the server
 * for (useTimeControls) and the animation's frame, playing or not (usePlayback). */
import { useEffect, useMemo, useState } from 'react';
import { DAY_MS } from './heatmapV2Settings';
import type { Direction, Quantity, TimeMode, V2Frame, V2Request, V2Response } from './heatmapV2Types';

const PLAY_STEP_MS = 1000;

/** Mode, quantity, count, ratio, direction and T1 of the request - and the request of them up to the page's time. */
export const useTimeControls = (time: number | null, rangeDays: number, planId: number | null) => {
  const [now] = useState(() => Date.now());
  const [mode, setMode] = useState<TimeMode>('average');
  const [quantity, setQuantity] = useState<Quantity>('diff');
  const [count, setCount] = useState(1);
  const [ratio, setRatio] = useState(false);
  const [direction, setDirection] = useState<Direction>('d+');
  const end = time ?? now;
  const [t1, setT1] = useState(() => end - DAY_MS);

  const request: V2Request = useMemo(
    () => ({
      mode,
      quantity,
      count,
      ratio,
      direction,
      planId,
      times: mode === 'average' ? [end] : mode === 'animation' ? [end - rangeDays * DAY_MS, end] : [t1, end],
    }),
    [mode, quantity, count, ratio, direction, planId, end, rangeDays, t1],
  );
  return { mode, setMode, quantity, setQuantity, count, setCount, ratio, setRatio, direction, setDirection, t1, setT1, end, request };
};

export type TimeControlState = ReturnType<typeof useTimeControls>;

/** The animation's shown frame, playing or not: new data start at the last frame (animation) or the only one. */
export const usePlayback = (data: V2Response | null, mode: TimeMode) => {
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const frames = data?.frames ?? [];
  const frameCount = frames.length;
  useEffect(() => {
    setFrameIndex(mode === 'animation' ? Math.max(0, frameCount - 1) : 0);
    setPlaying(false);
  }, [data, mode, frameCount]);
  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setInterval(() => {
      setFrameIndex((index) => {
        if (index + 1 >= frameCount) {
          setPlaying(false);
          return index;
        }
        return index + 1;
      });
    }, PLAY_STEP_MS);
    return () => window.clearInterval(timer);
  }, [playing, frameCount]);
  const frame: V2Frame | null = frames[Math.min(frameIndex, frameCount - 1)] ?? null;
  return { frames, frameCount, frameIndex, setFrameIndex, playing, setPlaying, frame, meta: frame?.meta ?? null };
};

export type Playback = ReturnType<typeof usePlayback>;
