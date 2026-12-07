import { useEffect, useState, type CSSProperties } from 'react';
import { canStartPull, pullArc, pullArmed, pullOffset, pullTurn, SLOP } from './pullToRefreshLogic';
import './PullToRefresh.css';

type Phase = 'idle' | 'pulling' | 'armed' | 'loading';

/** Where the indicator waits while the page reloads (px). */
const LOADING_OFFSET = 100;
/** A reload that did not happen (the browser asked and the user stayed). */
const LOADING_TIMEOUT_MS = 8000;

const reloadPage = () => window.location.reload();

const touchWith = (touches: TouchList, id: number) => {
  for (let index = 0; index < touches.length; index += 1) {
    if (touches[index].identifier === id) {
      return touches[index];
    }
  }
  return null;
};

/**
 * Pull-to-refresh for touch screens (the kiosk display has no browser bar,
 * and no reload button): a finger that starts in the upper third of the
 * window and drags down brings a spinner in from the top edge. The spinner
 * turns with the finger and fills its arc - at the trigger distance it
 * changes colour, and letting go there reloads the page. Letting go earlier,
 * a second finger or a sideways drag end it without a reload.
 *
 * Mounted once (App.tsx). The listeners are passive: the pull never blocks
 * scrolling, it only starts where nothing is scrolled (pullToRefreshLogic.ts).
 */
const PullToRefresh = ({ onRefresh = reloadPage }: { onRefresh?: () => void }) => {
  const [phase, setPhase] = useState<Phase>('idle');
  const [distance, setDistance] = useState(0);

  useEffect(() => {
    let start: { id: number; x: number; y: number } | null = null;
    let pulling = false;
    let travelled = 0;
    let loading = false;
    let timer: number | undefined;

    const release = () => {
      start = null;
      pulling = false;
      travelled = 0;
      setDistance(0);
      setPhase('idle');
    };

    const onStart = (event: TouchEvent) => {
      if (loading) {
        return;
      }
      if (event.touches.length > 1) {
        if (start) {
          release(); // a second finger: not a pull
        }
        return;
      }
      const touch = event.touches.length === 1 ? event.touches[0] : null;
      if (touch && canStartPull(event.target, touch.clientY)) {
        start = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
      }
    };

    const onMove = (event: TouchEvent) => {
      if (!start) {
        return;
      }
      const touch = touchWith(event.touches, start.id);
      if (!touch || event.touches.length !== 1 || window.scrollY > 0) {
        release();
        return;
      }
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (!pulling) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) {
          return;
        }
        if (dy <= 0 || Math.abs(dx) > dy) {
          start = null; // upwards or sideways: the page's own gesture
          return;
        }
        pulling = true;
      }
      travelled = Math.max(0, dy);
      setDistance(travelled);
      setPhase(pullArmed(travelled) ? 'armed' : 'pulling');
    };

    const onEnd = (event: TouchEvent) => {
      if (!start || touchWith(event.touches, start.id)) {
        return; // not the pull's finger
      }
      if (event.type === 'touchend' && pulling && pullArmed(travelled)) {
        start = null;
        pulling = false;
        loading = true;
        setPhase('loading');
        timer = window.setTimeout(() => {
          loading = false;
          release();
        }, LOADING_TIMEOUT_MS);
        onRefresh();
      } else {
        release();
      }
    };

    const passive = { passive: true } as const;
    document.addEventListener('touchstart', onStart, passive);
    document.addEventListener('touchmove', onMove, passive);
    document.addEventListener('touchend', onEnd, passive);
    document.addEventListener('touchcancel', onEnd, passive);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);
    };
  }, [onRefresh]);

  const style = {
    '--pull-offset': `${phase === 'loading' ? LOADING_OFFSET : pullOffset(distance)}px`,
    '--pull-turn': `${pullTurn(distance)}deg`,
    '--pull-arc': pullArc(distance),
  } as CSSProperties;

  return (
    <div
      className={`pull-refresh pull-refresh--${phase}`}
      style={style}
      aria-hidden="true"
      data-testid="pull-refresh"
      data-phase={phase}
    >
      <svg className="pull-refresh-spinner" viewBox="0 0 24 24">
        <circle className="pull-refresh-track" cx="12" cy="12" r="9" />
        <circle className="pull-refresh-arc" cx="12" cy="12" r="9" pathLength={100} />
      </svg>
    </div>
  );
};

export default PullToRefresh;
