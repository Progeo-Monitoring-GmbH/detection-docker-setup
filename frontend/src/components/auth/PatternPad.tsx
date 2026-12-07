import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extendPattern, pointAt, pointCentre, POINT_COUNT } from './patternLogic';
import './PatternPad.css';

/** Sides of the pad in its own units (the SVG scales to the available width). */
const SIZE = 300;
const POINTS = Array.from({ length: POINT_COUNT }, (_, point) => point);

type PatternPadProps = {
  /** The pattern on the pad - the page owns it (and clears it). */
  points: number[];
  onChange: (points: number[]) => void;
  /** The finger was lifted: the pattern as drawn. */
  onComplete: (points: number[]) => void;
  disabled?: boolean;
  /** Colours the drawn pattern: refused / accepted. */
  tone?: 'idle' | 'error' | 'ok';
  testId: string;
};

/**
 * The pad a login pattern is drawn on: nine points, connected with one
 * stroke of the finger (or the mouse, button held). Used on the pattern
 * login page and for setting the pattern in "Mein Konto". The rules live in
 * patternLogic.ts.
 */
const PatternPad = ({
  points,
  onChange,
  onComplete,
  disabled = false,
  tone = 'idle',
  testId,
}: PatternPadProps) => {
  const { t } = useTranslation();
  const pad = useRef<SVGSVGElement>(null);
  // The stroke being drawn (null: none) and where the finger is right now.
  const stroke = useRef<number[] | null>(null);
  const [finger, setFinger] = useState<{ x: number; y: number } | null>(null);

  /** The event's position in the pad's own units. */
  const position = (event: React.PointerEvent) => {
    const box = pad.current?.getBoundingClientRect();
    if (!box || box.width <= 0) {
      return null;
    }
    const scale = SIZE / box.width;
    return { x: (event.clientX - box.left) * scale, y: (event.clientY - box.top) * scale };
  };

  const follow = (event: React.PointerEvent) => {
    const at = position(event);
    if (!at || stroke.current === null) {
      return;
    }
    setFinger(at);
    const point = pointAt(at.x, at.y, SIZE);
    if (point === null) {
      return;
    }
    const next = extendPattern(stroke.current, point);
    if (next !== stroke.current) {
      stroke.current = next;
      onChange(next);
    }
  };

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (disabled) {
      return;
    }
    try {
      // Keeps the stroke when the finger leaves the pad.
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // No such pointer any more - the stroke then ends at the pad's edge.
    }
    stroke.current = [];
    onChange([]);
    follow(event);
  };

  const finish = () => {
    const drawn = stroke.current;
    stroke.current = null;
    setFinger(null);
    if (drawn && drawn.length > 0) {
      onComplete(drawn);
    }
  };

  const centres = points.map((point) => pointCentre(point, SIZE));
  const path = centres.map(({ x, y }) => `${x},${y}`).join(' ');
  const last = centres[centres.length - 1];

  return (
    <svg
      ref={pad}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={`pattern-pad pattern-pad--${tone}${disabled ? ' pattern-pad--disabled' : ''}`}
      role="img"
      aria-label={t('pattern_pad_label')}
      data-testid={testId}
      data-pattern-length={points.length}
      onPointerDown={onPointerDown}
      onPointerMove={follow}
      onPointerUp={finish}
      onPointerCancel={finish}
    >
      {centres.length > 1 && <polyline className="pattern-pad-line" points={path} />}
      {finger && last && (
        <line className="pattern-pad-line pattern-pad-line--open" x1={last.x} y1={last.y} x2={finger.x} y2={finger.y} />
      )}
      {POINTS.map((point) => {
        const { x, y } = pointCentre(point, SIZE);
        const used = points.includes(point);
        return (
          <g key={point} data-testid={`${testId}-point`} data-test-key={point} data-used={used}>
            <circle className={`pattern-pad-ring${used ? ' pattern-pad-ring--used' : ''}`} cx={x} cy={y} r={30} />
            <circle className={`pattern-pad-dot${used ? ' pattern-pad-dot--used' : ''}`} cx={x} cy={y} r={used ? 11 : 8} />
          </g>
        );
      })}
    </svg>
  );
};

export default PatternPad;
