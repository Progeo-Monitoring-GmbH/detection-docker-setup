import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Button, Form } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { metersToPixel } from './heatmapV2Model';
import {
  EMPTY_MARKERS,
  addReference,
  addSuspect,
  assignSuspect,
  axesOf,
  dimensionsOf,
  placeLabels,
  referenceLabel,
  removeReference,
  removeSuspect,
  suspectLabel,
  textWidth,
  updateReference,
  updateSuspect,
  usersOf,
  type Box,
  type LabelRequest,
  type Markers,
  type Point,
} from './heatmapV2Markers';
import type { V2Plan } from './heatmapV2Types';
import type { View } from './potentialInterpolation';

/** What a pointer grabbed or right-clicked. */
export type MarkerTarget =
  | { kind: 'ref'; id: number }
  | { kind: 'suspect'; id: number }
  | { kind: 'handle'; id: number }
  | { kind: 'label'; key: string };

const REF_CROSS = 34; // CSS pixels (spec 9)
const SUSPECT_CROSS = 24;
const AXIS_X = 84;
const AXIS_Y = 60;
const FONT = 12;
const DIMENSION_GAP = 18;

type LayerProps = {
  plan: V2Plan;
  /** The visible part (image pixels) - labels stay inside it. */
  view: View;
  markers: Markers;
  /** One CSS pixel in image pixels. */
  unitPx: number;
  onGrab: (target: MarkerTarget, event: ReactPointerEvent) => void;
  onMenu: (target: MarkerTarget | null, event: ReactMouseEvent) => void;
};

type Placed = { key: string; text: string; at: Point; className: string };

/** Image-pixel direction of a metre direction (Y is flipped). */
const pixelDirection = (v: Point) => ({ x: v.x, y: -v.y });

/**
 * Reference points (dark red, local axes and X handle), suspected spots
 * (dark blue) and their dimension lines - all in the map's image pixels.
 */
export const MarkerLayer = ({ plan, view, markers, unitPx, onGrab, onMenu }: LayerProps) => {
  const u = unitPx;
  const px = (p: Point) => {
    const { px: x, py: y } = metersToPixel(plan, p.x, p.y);
    return { x, y };
  };
  const dimensions = useMemo(() => dimensionsOf(markers), [markers]);

  // Automatic places of all texts, then the offsets moved by hand.
  const labels: Placed[] = useMemo(() => {
    const height = FONT * 1.35 * u;
    const obstacles: Box[] = [];
    const requests: LabelRequest[] = [];
    const texts = new Map<string, { text: string; className: string }>();
    const around = (c: Point, w: number, r: number): Point[] => [
      { x: c.x + r + w / 2, y: c.y - r },
      { x: c.x - r - w / 2, y: c.y - r },
      { x: c.x + r + w / 2, y: c.y + r },
      { x: c.x - r - w / 2, y: c.y + r },
      { x: c.x, y: c.y - r - height },
      { x: c.x, y: c.y + r + height },
    ];
    for (const ref of markers.refs) {
      const c = px(ref);
      obstacles.push({ x: c.x - (REF_CROSS / 2) * u, y: c.y - (REF_CROSS / 2) * u, w: REF_CROSS * u, h: REF_CROSS * u });
      const text = `${referenceLabel(ref)}${ref.angle ? ` · ${ref.angle.toFixed(1)}°` : ''}`;
      const w = textWidth(text, FONT) * u;
      texts.set(`B${ref.id}:label`, { text, className: 'heatmap-v2-marker-text heatmap-v2-marker-text--ref' });
      requests.push({ key: `B${ref.id}:label`, w, h: height, candidates: around(c, w, (REF_CROSS / 2) * u) });
    }
    for (const suspect of markers.suspects) {
      const c = px(suspect);
      obstacles.push({ x: c.x - (SUSPECT_CROSS / 2) * u, y: c.y - (SUSPECT_CROSS / 2) * u, w: SUSPECT_CROSS * u, h: SUSPECT_CROSS * u });
      const text = suspectLabel(suspect);
      const w = textWidth(text, FONT) * u;
      texts.set(`V${suspect.id}:label`, { text, className: 'heatmap-v2-marker-text heatmap-v2-marker-text--suspect' });
      requests.push({ key: `V${suspect.id}:label`, w, h: height, candidates: around(c, w, (SUSPECT_CROSS / 2) * u) });
    }
    for (const d of dimensions) {
      const a = px(d.from);
      const b = px(d.to);
      const n = pixelDirection(d.normal);
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
      const w = textWidth(d.text, FONT) * u;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Half the text's extent across the line.
      const half = (Math.abs(n.x) * w + Math.abs(n.y) * height) / 2;
      // Centre `distance` across the line (negative: the other side), `shift` along it.
      const at = (distance: number, shift: number) => ({
        x: mid.x + n.x * distance + along.x * shift,
        y: mid.y + n.y * distance + along.y * shift,
      });
      const beside = DIMENSION_GAP * u + 4 * u + half;
      const other = -(4 * u + half);
      const step = 1.3 * height;
      texts.set(d.key, { text: d.text, className: 'heatmap-v2-marker-text heatmap-v2-marker-text--dimension' });
      requests.push({
        key: d.key,
        w,
        h: height,
        candidates: [
          at(beside, 0),
          at(beside, step),
          at(beside, -step),
          at(beside, 2 * step),
          at(beside, -2 * step),
          at(other, 0),
          at(other, step),
          at(other, -step),
          at(beside + 2 * half, 0),
        ],
      });
    }
    const margin = 2 * u;
    const placed = placeLabels(requests, obstacles, {
      x: view.x + margin,
      y: view.y + margin,
      w: view.w - 2 * margin,
      h: view.h - 2 * margin,
    });
    return [...placed].map(([key, at]) => {
      const offset = markers.offsets[key];
      const { text, className } = texts.get(key)!;
      return { key, text, className, at: offset ? { x: at.x + offset.dx, y: at.y + offset.dy } : at };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, dimensions, u, plan, view]);

  const grab = (target: MarkerTarget) => (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    onGrab(target, event);
  };
  const menu = (target: MarkerTarget) => (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onMenu(target, event);
  };

  return (
    <g className="heatmap-v2-markers" data-testid="heatmap-v2-markers">
      <defs>
        <marker id="heatmap-v2-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,1 L10,5 L0,9 z" className="heatmap-v2-arrow" />
        </marker>
      </defs>
      {dimensions.map((d) => {
        const a = px(d.from);
        const b = px(d.to);
        const n = pixelDirection(d.normal);
        const off = DIMENSION_GAP * u;
        const gap = 3 * u;
        const ext = (p: Point) => (
          <line x1={p.x + n.x * gap} y1={p.y + n.y * gap} x2={p.x + n.x * (off + 4 * u)} y2={p.y + n.y * (off + 4 * u)} />
        );
        return (
          <g key={d.key} className="heatmap-v2-dimension" strokeWidth={u}>
            <line className="heatmap-v2-dimension-path" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeDasharray={`${4 * u} ${3 * u}`} />
            {ext(a)}
            {ext(b)}
            <line
              className="heatmap-v2-dimension-line"
              x1={a.x + n.x * off}
              y1={a.y + n.y * off}
              x2={b.x + n.x * off}
              y2={b.y + n.y * off}
              markerStart="url(#heatmap-v2-arrow)"
              markerEnd="url(#heatmap-v2-arrow)"
            />
          </g>
        );
      })}
      {markers.refs.map((ref) => {
        const c = px(ref);
        const { ex, ey } = axesOf(ref.angle);
        const x = pixelDirection(ex);
        const y = pixelDirection(ey);
        const half = (REF_CROSS / 2) * u;
        const handle = { x: c.x + x.x * AXIS_X * u, y: c.y + x.y * AXIS_X * u };
        const active = markers.active === ref.id;
        return (
          <g key={`B${ref.id}`} className={active ? 'heatmap-v2-ref heatmap-v2-ref--active' : 'heatmap-v2-ref'} data-testid={`heatmap-v2-ref-${ref.id}`}>
            {ref.axes && (
              <g className="heatmap-v2-ref-axes" strokeWidth={1.4 * u} strokeDasharray={`${6 * u} ${4 * u}`}>
                <line x1={c.x - x.x * AXIS_X * u} y1={c.y - x.y * AXIS_X * u} x2={handle.x} y2={handle.y} />
                <line x1={c.x - y.x * AXIS_Y * u} y1={c.y - y.y * AXIS_Y * u} x2={c.x + y.x * AXIS_Y * u} y2={c.y + y.y * AXIS_Y * u} />
                <text x={handle.x + x.x * 8 * u} y={handle.y + x.y * 8 * u + 4 * u} fontSize={FONT * u} className="heatmap-v2-axis-text">
                  x′
                </text>
                <text x={c.x + y.x * (AXIS_Y + 8) * u} y={c.y + y.y * (AXIS_Y + 8) * u + 4 * u} fontSize={FONT * u} className="heatmap-v2-axis-text">
                  y′
                </text>
              </g>
            )}
            <g className="heatmap-v2-cross" onPointerDown={grab({ kind: 'ref', id: ref.id })} onContextMenu={menu({ kind: 'ref', id: ref.id })}>
              <rect x={c.x - half} y={c.y - half} width={2 * half} height={2 * half} className="heatmap-v2-hit" />
              <path d={`M${c.x - half},${c.y} H${c.x + half} M${c.x},${c.y - half} V${c.y + half}`} className="heatmap-v2-cross-halo" strokeWidth={5 * u} />
              <path d={`M${c.x - half},${c.y} H${c.x + half} M${c.x},${c.y - half} V${c.y + half}`} className="heatmap-v2-cross-ref" strokeWidth={2.4 * u} />
              <title>{referenceLabel(ref)}</title>
            </g>
            {ref.axes && !ref.locked && (
              <circle
                cx={handle.x}
                cy={handle.y}
                r={6 * u}
                strokeWidth={1.5 * u}
                className="heatmap-v2-ref-handle"
                onPointerDown={grab({ kind: 'handle', id: ref.id })}
                onContextMenu={menu({ kind: 'ref', id: ref.id })}
                data-testid={`heatmap-v2-ref-handle-${ref.id}`}
              />
            )}
          </g>
        );
      })}
      {markers.suspects.map((suspect) => {
        const c = px(suspect);
        const half = (SUSPECT_CROSS / 2) * u * Math.SQRT1_2;
        const d = `M${c.x - half},${c.y - half} L${c.x + half},${c.y + half} M${c.x - half},${c.y + half} L${c.x + half},${c.y - half}`;
        return (
          <g
            key={`V${suspect.id}`}
            className="heatmap-v2-cross"
            onPointerDown={grab({ kind: 'suspect', id: suspect.id })}
            onContextMenu={menu({ kind: 'suspect', id: suspect.id })}
            data-testid={`heatmap-v2-suspect-${suspect.id}`}
          >
            <rect x={c.x - half} y={c.y - half} width={2 * half} height={2 * half} className="heatmap-v2-hit" />
            <path d={d} className="heatmap-v2-cross-halo" strokeWidth={5 * u} />
            <path d={d} className="heatmap-v2-cross-suspect" strokeWidth={2.4 * u} />
            <title>{suspectLabel(suspect)}</title>
          </g>
        );
      })}
      {labels.map((label) => (
        <text
          key={label.key}
          x={label.at.x}
          y={label.at.y}
          fontSize={FONT * u}
          strokeWidth={3 * u}
          className={label.className}
          onPointerDown={grab({ kind: 'label', key: label.key })}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onMenu(null, event);
          }}
        >
          {label.text}
        </text>
      ))}
    </g>
  );
};

// -- context menu ------------------------------------------------------------------

export type MenuState = {
  clientX: number;
  clientY: number;
  /** The clicked place in metres. */
  at: Point;
  target: { kind: 'ref' | 'suspect'; id: number } | null;
};

type Step = 'main' | 'ref' | 'suspect' | 'rename' | 'angle' | 'confirm';

type MenuProps = {
  state: MenuState;
  markers: Markers;
  onChange: (update: (markers: Markers) => Markers) => void;
  /** Turn the reference's X axis towards the next clicked point. */
  onAlign: (ref: number) => void;
  onClose: () => void;
};

type Apply = (update: (markers: Markers) => Markers) => void;
type Reference = Markers['refs'][number];
type Suspect = Markers['suspects'][number];

/** What every step of the menu gets: the menu, the name being typed and the actions. */
type StepProps = {
  state: MenuState;
  markers: Markers;
  text: string;
  setText: (text: string) => void;
  /** Changes the markers and closes the menu. */
  apply: Apply;
  /** Goes to a form with `initial` as its text. */
  ask: (next: Step, initial?: string) => void;
  setStep: (step: Step) => void;
  onAlign: (ref: number) => void;
  onClose: () => void;
};

/** An entry of the menu. */
const MenuItem = ({ label, onClick, testId, disabled = false }: { label: string; onClick: () => void; testId?: string; disabled?: boolean }) => (
  <button type="button" className="dropdown-item" onClick={onClick} disabled={disabled} data-testid={testId}>
    {label}
  </button>
);

/** Closes the menu without a change. */
const CancelButton = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation();
  return (
    <Button size="sm" variant="outline-secondary" onClick={onClose}>
      {t('heatmap_v2_marker_cancel')}
    </Button>
  );
};

/** The name of a new or renamed marker - Enter confirms. */
const NameField = ({ text, setText, onEnter, placeholder }: Pick<StepProps, 'text' | 'setText'> & { onEnter: () => void; placeholder: string }) => {
  const { t } = useTranslation();
  return (
    <Form.Control
      size="sm"
      autoFocus
      value={text}
      placeholder={placeholder}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onEnter();
      }}
      aria-label={t('heatmap_v2_marker_name')}
      data-testid="heatmap-v2-marker-name"
    />
  );
};

/** A new reference point at the clicked place, with its name. */
const ReferenceForm = ({ state, markers, text, setText, apply, onClose }: StepProps) => {
  const { t } = useTranslation();
  const done = () => apply((m) => addReference(m, state.at, text));
  return (
    <div className="heatmap-v2-menu-form">
      <div className="dropdown-header">{t('heatmap_v2_marker_set_reference')}</div>
      <NameField text={text} setText={setText} onEnter={done} placeholder={`B${markers.refs.reduce((max, r) => Math.max(max, r.id), 0) + 1}`} />
      <div className="heatmap-v2-menu-buttons">
        <Button size="sm" onClick={done} data-testid="heatmap-v2-marker-confirm">
          {t('heatmap_v2_marker_ok')}
        </Button>
        <CancelButton onClose={onClose} />
      </div>
    </div>
  );
};

/** Which reference a new suspected spot is measured from: the active one, another or none. */
const SuspectChoices = ({ markers, add, onClose }: Pick<StepProps, 'markers' | 'onClose'> & { add: (refId: number | null) => void }) => {
  const { t } = useTranslation();
  const active = markers.refs.find((r) => r.id === markers.active);
  const others = markers.refs.filter((r) => r.id !== markers.active);
  return (
    <div className="heatmap-v2-menu-choices">
      {active && (
        <Button size="sm" onClick={() => add(active.id)} data-testid="heatmap-v2-marker-confirm">
          {t('heatmap_v2_marker_with_reference', { label: referenceLabel(active) })}
        </Button>
      )}
      {others.map((r) => (
        <Button key={r.id} size="sm" variant="outline-primary" onClick={() => add(r.id)}>
          {t('heatmap_v2_marker_with_reference', { label: referenceLabel(r) })}
        </Button>
      ))}
      <Button size="sm" variant="outline-secondary" onClick={() => add(null)} data-testid="heatmap-v2-marker-no-reference">
        {t('heatmap_v2_marker_no_reference')}
      </Button>
      <CancelButton onClose={onClose} />
    </div>
  );
};

/** A new suspected spot at the clicked place, with its name and reference. */
const SuspectForm = ({ state, markers, text, setText, apply, onClose }: StepProps) => {
  const { t } = useTranslation();
  const add = (refId: number | null) => apply((m) => addSuspect(m, state.at, text, refId));
  return (
    <div className="heatmap-v2-menu-form">
      <div className="dropdown-header">{t('heatmap_v2_marker_set_suspect')}</div>
      <NameField text={text} setText={setText} onEnter={() => add(markers.active)} placeholder={`V${markers.suspects.reduce((max, s) => Math.max(max, s.id), 0) + 1}`} />
      {markers.refs.length ? (
        <SuspectChoices markers={markers} add={add} onClose={onClose} />
      ) : (
        <div className="heatmap-v2-menu-buttons">
          <Button size="sm" onClick={() => add(null)} data-testid="heatmap-v2-marker-confirm">
            {t('heatmap_v2_marker_ok')}
          </Button>
          <CancelButton onClose={onClose} />
        </div>
      )}
    </div>
  );
};

type Targets = { reference?: Reference; suspect?: Suspect };

/** A reference point's or suspected spot's new name. */
const RenameForm = ({ reference, suspect, text, setText, apply, onClose }: StepProps & Targets) => {
  const { t } = useTranslation();
  const done = () =>
    apply((m) => (reference ? updateReference(m, reference.id, { name: text }) : updateSuspect(m, suspect!.id, { name: text })));
  return (
    <div className="heatmap-v2-menu-form">
      <div className="dropdown-header">{t('heatmap_v2_marker_rename')}</div>
      <NameField text={text} setText={setText} onEnter={done} placeholder={reference ? `B${reference.id}` : `V${suspect!.id}`} />
      <div className="heatmap-v2-menu-buttons">
        <Button size="sm" onClick={done}>
          {t('heatmap_v2_marker_ok')}
        </Button>
        <CancelButton onClose={onClose} />
      </div>
    </div>
  );
};

/** A reference's angle typed in (degrees, decimal comma or point). */
const AngleForm = ({ reference, text, setText, apply, onClose }: StepProps & { reference: Reference }) => {
  const { t } = useTranslation();
  const value = Number(text.replace(',', '.'));
  const done = () => {
    if (Number.isFinite(value)) apply((m) => updateReference(m, reference.id, { angle: value }));
  };
  return (
    <div className="heatmap-v2-menu-form">
      <div className="dropdown-header">{t('heatmap_v2_marker_angle')}</div>
      <Form.Control
        size="sm"
        autoFocus
        inputMode="decimal"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') done();
        }}
        isInvalid={text.trim() !== '' && !Number.isFinite(value)}
        aria-label={t('heatmap_v2_marker_angle')}
        data-testid="heatmap-v2-marker-angle"
      />
      <div className="heatmap-v2-menu-buttons">
        <Button size="sm" onClick={done} disabled={!Number.isFinite(value) || text.trim() === ''}>
          {t('heatmap_v2_marker_ok')}
        </Button>
        <CancelButton onClose={onClose} />
      </div>
    </div>
  );
};

/** Removing a reference that suspected spots are measured from: asked first. */
const RemoveConfirm = ({ reference, markers, apply, onClose }: StepProps & { reference: Reference }) => {
  const { t } = useTranslation();
  return (
    <div className="heatmap-v2-menu-form">
      <div className="heatmap-v2-menu-text">
        {t('heatmap_v2_marker_remove_confirm', { label: referenceLabel(reference), count: usersOf(markers, reference.id) })}
      </div>
      <div className="heatmap-v2-menu-buttons">
        <Button size="sm" variant="danger" onClick={() => apply((m) => removeReference(m, reference.id))} data-testid="heatmap-v2-marker-confirm">
          {t('heatmap_v2_marker_remove')}
        </Button>
        <CancelButton onClose={onClose} />
      </div>
    </div>
  );
};

/** A reference point's entries: activate, rename, angle, align, lock, axes, remove. */
const ReferenceActions = ({ reference: ref, markers, apply, ask, setStep, onAlign, onClose }: StepProps & { reference: Reference }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="dropdown-header">
        <strong>{referenceLabel(ref)}</strong> · {ref.angle.toFixed(1)}°
      </div>
      {markers.active !== ref.id && <MenuItem label={t('heatmap_v2_marker_activate')} onClick={() => apply((m) => ({ ...m, active: ref.id }))} />}
      <MenuItem label={t('heatmap_v2_marker_rename')} onClick={() => ask('rename', ref.name)} />
      <MenuItem label={t('heatmap_v2_marker_angle')} onClick={() => ask('angle', String(ref.angle))} testId="heatmap-v2-marker-angle-item" disabled={ref.locked} />
      <MenuItem
        label={t('heatmap_v2_marker_align_point')}
        onClick={() => {
          onAlign(ref.id);
          onClose();
        }}
        disabled={ref.locked}
      />
      <MenuItem label={t('heatmap_v2_marker_reset_angle')} onClick={() => apply((m) => updateReference(m, ref.id, { angle: 0 }))} disabled={ref.locked || ref.angle === 0} />
      <MenuItem
        label={ref.locked ? t('heatmap_v2_marker_unlock') : t('heatmap_v2_marker_lock')}
        onClick={() => apply((m) => updateReference(m, ref.id, { locked: !ref.locked }))}
      />
      <MenuItem
        label={ref.axes ? t('heatmap_v2_marker_axes_hide') : t('heatmap_v2_marker_axes_show')}
        onClick={() => apply((m) => updateReference(m, ref.id, { axes: !ref.axes }))}
      />
      <div className="dropdown-divider" />
      <MenuItem
        label={t('heatmap_v2_marker_remove')}
        onClick={() => (usersOf(markers, ref.id) ? setStep('confirm') : apply((m) => removeReference(m, ref.id)))}
        testId="heatmap-v2-marker-remove"
      />
    </>
  );
};

/** A suspected spot's entries: rename, measure from the active reference or none, remove. */
const SuspectActions = ({ suspect, markers, apply, ask }: StepProps & { suspect: Suspect }) => {
  const { t } = useTranslation();
  const own = markers.refs.find((r) => r.id === suspect.ref);
  const active = markers.refs.find((r) => r.id === markers.active);
  return (
    <>
      <div className="dropdown-header">
        <strong>{suspectLabel(suspect)}</strong>
        {own ? ` · ${referenceLabel(own)}` : ` · ${t('heatmap_v2_marker_no_reference')}`}
      </div>
      <MenuItem label={t('heatmap_v2_marker_rename')} onClick={() => ask('rename', suspect.name)} />
      {active && active.id !== suspect.ref && (
        <MenuItem
          label={t('heatmap_v2_marker_with_reference', { label: referenceLabel(active) })}
          onClick={() => apply((m) => assignSuspect(m, suspect.id, active.id))}
          testId="heatmap-v2-marker-assign"
        />
      )}
      {suspect.ref != null && <MenuItem label={t('heatmap_v2_marker_no_reference')} onClick={() => apply((m) => assignSuspect(m, suspect.id, null))} />}
      <div className="dropdown-divider" />
      <MenuItem label={t('heatmap_v2_marker_remove')} onClick={() => apply((m) => removeSuspect(m, suspect.id))} testId="heatmap-v2-marker-remove" />
    </>
  );
};

/** The plan's entries: a new reference or suspected spot, the automatic label layout, clear all. */
const PlanActions = ({ markers, apply, ask }: StepProps) => {
  const { t } = useTranslation();
  const any = markers.refs.length + markers.suspects.length > 0;
  return (
    <>
      <MenuItem label={t('heatmap_v2_marker_set_reference')} onClick={() => ask('ref')} testId="heatmap-v2-marker-add-ref" />
      <MenuItem label={t('heatmap_v2_marker_set_suspect')} onClick={() => ask('suspect')} testId="heatmap-v2-marker-add-suspect" />
      {Object.keys(markers.offsets).length > 0 && <MenuItem label={t('heatmap_v2_marker_auto_layout')} onClick={() => apply((m) => ({ ...m, offsets: {} }))} />}
      {any && (
        <>
          <div className="dropdown-divider" />
          <MenuItem label={t('heatmap_v2_marker_clear')} onClick={() => apply(() => EMPTY_MARKERS)} />
        </>
      )}
    </>
  );
};

/** The right-clicked reference point or suspected spot (if it still exists). */
const targetsOf = ({ target }: MenuState, markers: Markers): Targets => ({
  reference: target?.kind === 'ref' ? markers.refs.find((r) => r.id === target.id) : undefined,
  suspect: target?.kind === 'suspect' ? markers.suspects.find((s) => s.id === target.id) : undefined,
});

/** The menu's content for its step and the right-clicked marker. */
const MenuBody = (props: StepProps & { step: Step }) => {
  const { step } = props;
  const { reference, suspect } = targetsOf(props.state, props.markers);
  if (step === 'ref') return <ReferenceForm {...props} />;
  if (step === 'suspect') return <SuspectForm {...props} />;
  if (step === 'rename' && (reference || suspect)) return <RenameForm {...props} reference={reference} suspect={suspect} />;
  if (step === 'angle' && reference) return <AngleForm {...props} reference={reference} />;
  if (step === 'confirm' && reference) return <RemoveConfirm {...props} reference={reference} />;
  if (reference) return <ReferenceActions {...props} reference={reference} />;
  if (suspect) return <SuspectActions {...props} suspect={suspect} />;
  return <PlanActions {...props} />;
};

/** The right-click menu at the pointer, kept inside the window (spec 9). */
export const MarkerMenu = ({ state, markers, onChange, onAlign, onClose }: MenuProps) => {
  const box = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<Step>('main');
  const [text, setText] = useState('');
  const [place, setPlace] = useState({ left: state.clientX, top: state.clientY });

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    setPlace({
      left: Math.max(4, Math.min(state.clientX, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(state.clientY, window.innerHeight - height - 4)),
    });
  }, [state.clientX, state.clientY, step]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onDown = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);

  const apply = (update: (markers: Markers) => Markers) => {
    onChange(update);
    onClose();
  };
  const ask = (next: Step, initial = '') => {
    setText(initial);
    setStep(next);
  };
  return (
    <div
      ref={box}
      className="dropdown-menu show heatmap-v2-menu"
      style={{ left: place.left, top: place.top }}
      role="menu"
      onContextMenu={(event) => event.preventDefault()}
      data-testid="heatmap-v2-marker-menu"
    >
      <MenuBody
        step={step}
        setStep={setStep}
        state={state}
        markers={markers}
        text={text}
        setText={setText}
        apply={apply}
        ask={ask}
        onAlign={onAlign}
        onClose={onClose}
      />
    </div>
  );
};
