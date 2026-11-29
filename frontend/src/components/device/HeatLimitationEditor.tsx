import { useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Button, Form } from 'react-bootstrap';
import { ArrowCounterclockwise, Check2, Copy, PencilSquare, PlusLg, Scissors, SlashLg, Trash, XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { plotTheme } from '../../styles/plotTheme';
import { showRequestError, showSuccessBar } from '../ui/Snackbar.jsx';
import { childTestId } from '../../testIds';
import HeatLimitationCopyPicker from './HeatLimitationCopyPicker';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import FloatingActionBar from '../ui/kit/FloatingActionBar';
import { toScreen, toWorld, type View, type WorldSize } from './heatmapCanvas';
import {
  centroid,
  isComplete,
  kindOf,
  limitationLabel,
  minPoints,
  nearestEdge,
  toPlanPoint,
  toWorldPoint,
  type Point,
} from './heatLimitations';
import type { HeatLimitation, HeatLimitationKind, SensorHeatmapLageplanData } from './sensorHeatmapTypes';
import './HeatLimitationEditor.css';

/** The limitation being drawn: a new one (id null) or a copy of an existing one. */
type HeatLimitationDraft = { id: string | null; name: string; points: Point[]; kind: HeatLimitationKind };

const DRAFT_COLOR = plotTheme.brandOrange;
const AREA_COLOR = plotTheme.brandBlue;
/** A cut-out: no heat in it. */
const CUTOUT_COLOR = '#b42318';
/** A hard border: the heat stops at it. */
const BARRIER_COLOR = '#212529';
const HANDLE_RADIUS = 7;

/** The i18n key of the floating bar's message, per kind being drawn. */
const FLOATING_KEY: Record<HeatLimitationKind, string> = {
  area: 'heat_limit_floating',
  cutout: 'heat_limit_floating_cutout',
  barrier: 'heat_limit_floating_barrier',
};


/**
 * Heat limitations of the shown Lageplan (ProgeoLageplan.heat_limitations)
 * and their editing - staff and superusers draw an area, a cut-out (no heat
 * in it) or a hard border (an open line the heat doesn't cross) as draggable
 * points on the plan (Lageplan wizard, HeatLimitationStage) and confirm it
 * (POST /v1/location/<id>/heat-limitations/),
 * edit, delete or copy existing ones. The saved list is kept per plan until
 * the plans change (a new response brings it along).
 */
export const useHeatLimitationEditor = ({
  plans,
  plan,
  editable,
  onChange,
}: {
  plans: SensorHeatmapLageplanData[] | null;
  plan: SensorHeatmapLageplanData | null;
  /** Whether the user may edit (staff or superuser, plan image shown). */
  editable: boolean;
  /** Called with a plan's new list after every save - the owner of `plans` keeps it. */
  onChange?: (planId: number, areas: HeatLimitation[]) => void;
}) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [saved, setSaved] = useState<{ plans: typeof plans; byPlan: Record<number, HeatLimitation[]> } | null>(null);
  const [drawn, setDrawn] = useState<{ planId: number | null; draft: HeatLimitationDraft } | null>(null);
  const [busy, setBusy] = useState(false);

  const planId = plan?.id ?? null;
  const locationId = plan?.location_id ?? null;
  const savedAreas = planId != null && saved?.plans === plans ? saved.byPlan[planId] : undefined;
  const areas = useMemo(() => savedAreas ?? plan?.heat_limitations ?? [], [savedAreas, plan]);
  const canEdit = editable && planId != null && locationId != null;
  // Another plan (or no editing): whatever was drawn belonged to the previous one.
  const draft = canEdit && drawn?.planId === planId ? drawn.draft : null;
  const setDraft = (
    change: HeatLimitationDraft | null | ((current: HeatLimitationDraft | null) => HeatLimitationDraft | null),
  ) =>
    setDrawn((current) => {
      const next = typeof change === 'function' ? change(current?.planId === planId ? current.draft : null) : change;
      return next ? { planId, draft: next } : null;
    });

  /** The areas as the heat field is clipped right now: the draft (once it is
   * an area) in place of the one it edits. */
  const shownAreas = useMemo(() => {
    if (!draft || !isComplete(draft)) {
      return areas;
    }
    const preview = { id: draft.id ?? '__draft__', name: draft.name, points: draft.points, kind: draft.kind };
    return draft.id ? areas.map((area) => (area.id === draft.id ? preview : area)) : [...areas, preview];
  }, [areas, draft]);

  /** The plan's new list, as every save response sends it. */
  const remember = (list: HeatLimitation[]) => {
    if (planId == null) {
      return;
    }
    setSaved((current) => ({
      plans,
      byPlan: { ...(current?.plans === plans ? current.byPlan : {}), [planId]: list },
    }));
    onChange?.(planId, list);
  };

  const post = (suffix: string, data: Record<string, unknown>, success: string) => {
    if (planId == null || locationId == null) {
      return;
    }
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${locationId}/heat-limitations/${suffix}`,
      { lageplan_id: planId, ...data },
      (response) => {
        remember((response?.data?.heat_limitations ?? []) as HeatLimitation[]);
        setDraft(null);
        setBusy(false);
        showSuccessBar(enqueueSnackbar, success);
      },
      (error) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('heat_limit_save_failed'), error);
      },
    );
  };

  /**
   * Copies areas of another plan into the current one: each is POSTed
   * without its old id (a new area is created) and with its points
   * unchanged - they are normalized to the plan image already. Stops at the
   * first failure; returns whether every area was saved.
   */
  const copyAreas = async (sourceAreas: HeatLimitation[]): Promise<boolean> => {
    if (planId == null || locationId == null || sourceAreas.length === 0) {
      return false;
    }
    setBusy(true);
    for (const area of sourceAreas) {
      const stored = await new Promise<boolean>((resolve) => {
        void axiosConfig.perform_post(
          auth,
          `/v1/location/${locationId}/heat-limitations/`,
          { lageplan_id: planId, name: area.name, points: area.points, kind: kindOf(area) },
          (response) => {
            remember((response?.data?.heat_limitations ?? []) as HeatLimitation[]);
            resolve(true);
          },
          (error) => {
            showRequestError(enqueueSnackbar, t('heat_limit_save_failed'), error);
            resolve(false);
          },
        );
      });
      if (!stored) {
        setBusy(false);
        return false;
      }
    }
    setBusy(false);
    showSuccessBar(enqueueSnackbar, t('heat_limit_saved'));
    return true;
  };

  /**
   * Replaces the areas of the plan (e.g. with the auto-detected ones -
   * POST heat-limitations/replace/) - the cut-outs and hard borders stay;
   * resolves with whether it was stored.
   */
  const replaceAreas = (next: Array<Pick<HeatLimitation, 'name' | 'points'>>): Promise<boolean> =>
    new Promise((resolve) => {
      if (planId == null || locationId == null) {
        resolve(false);
        return;
      }
      setBusy(true);
      void axiosConfig.perform_post(
        auth,
        `/v1/location/${locationId}/heat-limitations/replace/`,
        { lageplan_id: planId, areas: next.map(({ name, points }) => ({ name, points })) },
        (response) => {
          remember((response?.data?.heat_limitations ?? []) as HeatLimitation[]);
          setDraft(null);
          setBusy(false);
          showSuccessBar(enqueueSnackbar, t('heat_limit_saved'));
          resolve(true);
        },
        (error) => {
          setBusy(false);
          showRequestError(enqueueSnackbar, t('heat_limit_save_failed'), error);
          resolve(false);
        },
      );
    });

  const updatePoints = (change: (points: Point[]) => Point[]) =>
    setDraft((current) => (current ? { ...current, points: change(current.points) } : current));

  return {
    areas,
    shownAreas,
    draft,
    busy,
    canEdit,
    /** Draws a new limitation of `kind` (default: an area). */
    start: (kind: HeatLimitationKind = 'area') => setDraft({ id: null, name: '', points: [], kind }),
    edit: (area: HeatLimitation) =>
      setDraft({ id: area.id, name: area.name ?? '', points: [...area.points], kind: kindOf(area) }),
    cancel: () => setDraft(null),
    setName: (name: string) => setDraft((current) => (current ? { ...current, name } : current)),
    /** A click on the plan: a new limitation grows at its end, an existing one
     * gets the point in its nearest edge (a hard border: of its open line). */
    addPoint: (point: Point, world: WorldSize) =>
      updatePoints((points) => {
        if (!draft?.id || points.length < minPoints(draft.kind)) {
          return [...points, point];
        }
        const worldPoints = points.map((p) => toWorldPoint(p, world));
        const { index } = nearestEdge(worldPoints, toWorldPoint(point, world), draft.kind !== 'barrier');
        return [...points.slice(0, index + 1), point, ...points.slice(index + 1)];
      }),
    /** Shift + drag: the area / cut-out becomes the dragged rectangle (plan
     * positions of two opposite corners). */
    setRectangle: ([x0, y0]: Point, [x1, y1]: Point) =>
      updatePoints(() => [
        [Math.min(x0, x1), Math.min(y0, y1)],
        [Math.max(x0, x1), Math.min(y0, y1)],
        [Math.max(x0, x1), Math.max(y0, y1)],
        [Math.min(x0, x1), Math.max(y0, y1)],
      ]),
    movePoint: (index: number, point: Point) =>
      updatePoints((points) => points.map((p, i) => (i === index ? point : p))),
    removePoint: (index: number) => updatePoints((points) => points.filter((_, i) => i !== index)),
    /** D + drag: removes the draft's points with these indices. */
    removePoints: (indices: number[]) => {
      const gone = new Set(indices);
      updatePoints((points) => points.filter((_, i) => !gone.has(i)));
    },
    undoPoint: () => updatePoints((points) => points.slice(0, -1)),
    confirm: () => {
      if (draft && isComplete(draft)) {
        post(
          '',
          { id: draft.id ?? undefined, name: draft.name, points: draft.points, kind: draft.kind },
          t('heat_limit_saved'),
        );
      }
    },
    copyAreas,
    replaceAreas,
    /** Deletes the area - asked first by HeatLimitationBar's confirmation. */
    remove: (area: HeatLimitation) => post('delete/', { id: area.id }, t('heat_limit_deleted')),
  };
};

export type HeatLimitationEditor = ReturnType<typeof useHeatLimitationEditor>;

/**
 * The controls above the plan (staff and superusers): "Create
 * Heat-Limitation", "Cut out", "Hard border", "Copy from existing project"
 * (HeatLimitationCopyPicker) and the existing limitations with edit /
 * delete - while drawing, the name, the hint and Confirm / Cancel.
 */
export const HeatLimitationBar = ({
  editor,
  testId = 'heat-limit',
}: {
  editor: HeatLimitationEditor;
  /** Prefix of the bar's test ids: "<testId>-bar", "-draft", "-create", "-copy", "-chip" (key: area id), ... */
  testId?: string;
}) => {
  const { t } = useTranslation();
  const [copyOpen, setCopyOpen] = useState(false);
  // The area whose delete waits for the confirmation.
  const [deleting, setDeleting] = useState<HeatLimitation | null>(null);
  if (!editor.canEdit) {
    return null;
  }
  const { draft, busy } = editor;

  if (draft) {
    const enough = isComplete(draft);
    const barrier = draft.kind === 'barrier';
    return (
      <div className="d-flex flex-wrap align-items-center gap-2" data-testid={childTestId(testId, 'draft')}>
        <Form.Control
          size="sm"
          className="heat-limit-name"
          placeholder={t('heat_limit_name')}
          aria-label={t('heat_limit_name')}
          value={draft.name}
          maxLength={100}
          onChange={(event) => editor.setName(event.target.value)}
          data-testid={childTestId(testId, 'name')}
        />
        <span className="small text-muted" data-testid={childTestId(testId, 'hint')}>
          {t(draft.id ? 'heat_limit_hint_edit' : 'heat_limit_hint_create', { count: draft.points.length })}
          {!barrier && ` ${t('heat_limit_hint_rect')}`}
        </span>
        {!draft.id && (
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={editor.undoPoint}
            disabled={busy || draft.points.length === 0}
            data-testid={childTestId(testId, 'undo')}
          >
            <ArrowCounterclockwise className="me-1" />
            {t('heat_limit_undo')}
          </Button>
        )}
        {/* Confirm / Cancel float at the bottom of the window - found at once. */}
        <FloatingActionBar
          message={draft.name ? `“${draft.name}”: ${t(FLOATING_KEY[draft.kind], { count: draft.points.length })}` : t(FLOATING_KEY[draft.kind], { count: draft.points.length })}
          detail={enough ? undefined : t(barrier ? 'heat_limit_floating_more_barrier' : 'heat_limit_floating_more')}
          actions={[
            {
              label: t('heat_limit_cancel'),
              variant: 'secondary',
              icon: <XLg aria-hidden />,
              disabled: busy,
              onClick: editor.cancel,
              testId: childTestId(testId, 'cancel'),
            },
            {
              label: t('heat_limit_confirm'),
              icon: <Check2 aria-hidden />,
              busy,
              disabled: !enough,
              onClick: editor.confirm,
              testId: childTestId(testId, 'confirm'),
            },
          ]}
          testId={childTestId(testId, 'floating')}
        />
      </div>
    );
  }

  return (
    <>
      <div className="d-flex flex-wrap align-items-center gap-2" data-testid={childTestId(testId, 'bar')}>
        <Button
          size="sm"
          variant="outline-primary"
          onClick={() => editor.start()}
          disabled={busy}
          data-testid={childTestId(testId, 'create')}
        >
          <PlusLg className="me-1" />
          {t('heat_limit_create')}
        </Button>
        <Button
          size="sm"
          variant="outline-danger"
          onClick={() => editor.start('cutout')}
          disabled={busy}
          title={t('heat_limit_cutout_title')}
          data-testid={childTestId(testId, 'cutout')}
        >
          <Scissors className="me-1" />
          {t('heat_limit_cutout')}
        </Button>
        <Button
          size="sm"
          variant="outline-dark"
          onClick={() => editor.start('barrier')}
          disabled={busy}
          title={t('heat_limit_barrier_title')}
          data-testid={childTestId(testId, 'barrier')}
        >
          <SlashLg className="me-1" />
          {t('heat_limit_barrier')}
        </Button>
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={() => setCopyOpen(true)}
          disabled={busy}
          data-testid={childTestId(testId, 'copy')}
        >
          <Copy className="me-1" />
          {t('heat_limit_copy')}
        </Button>
        {editor.areas.map((area) => (
          <span
            key={area.id}
            className={`heat-limit-chip heat-limit-chip--${kindOf(area)} d-inline-flex align-items-center gap-1 small border rounded-pill ps-2 pe-1`}
            data-testid={childTestId(testId, 'chip')}
            data-test-key={area.id}
            data-kind={kindOf(area)}
          >
            {kindOf(area) === 'cutout' && <Scissors aria-hidden />}
            {kindOf(area) === 'barrier' && <SlashLg aria-hidden />}
            {limitationLabel(editor.areas, area, t)}
            <Button
              size="sm"
              variant="link"
              className="p-0 px-1"
              title={t('heat_limit_edit')}
              aria-label={t('heat_limit_edit')}
              onClick={() => editor.edit(area)}
              disabled={busy}
              data-testid={childTestId(testId, 'edit')}
              data-test-key={area.id}
            >
              <PencilSquare />
            </Button>
            <Button
              size="sm"
              variant="link"
              className="p-0 px-1 text-danger"
              title={t('heat_limit_delete')}
              aria-label={t('heat_limit_delete')}
              onClick={() => setDeleting(area)}
              disabled={busy}
              data-testid={childTestId(testId, 'delete')}
              data-test-key={area.id}
            >
              <Trash />
            </Button>
          </span>
        ))}
      </div>
      {copyOpen && (
        <HeatLimitationCopyPicker
          onClose={() => setCopyOpen(false)}
          onCopy={editor.copyAreas}
          testId={childTestId(testId, 'copy-dialog')}
        />
      )}
      <ConfirmDialog
        show={deleting !== null}
        title={t('heat_limit_delete_title')}
        message={t('heat_limit_delete_confirm', {
          name: deleting?.name || t('heat_limit_unnamed'),
          count: deleting?.points.length ?? 0,
        })}
        confirmLabel={t('heat_limit_delete')}
        cancelLabel={t('heat_limit_cancel')}
        onConfirm={() => {
          if (deleting) {
            editor.remove(deleting);
          }
          setDeleting(null);
        }}
        onCancel={() => setDeleting(null)}
        testId={childTestId(testId, 'delete-dialog')}
      />
    </>
  );
};

/**
 * The limitations over the plan canvas (staff and superusers), in its view:
 * saved areas outlined (blue) with their name, cut-outs red and hatched,
 * hard borders as solid dark lines; the draft with draggable points
 * (double-click removes one). Only the points take the pointer - the canvas
 * below keeps zooming, moving and, while drawing, receives the clicks that
 * add points.
 */
export const HeatLimitationLayer = ({
  editor,
  view,
  world,
  width,
  height,
  testId = 'heat-limit',
}: {
  editor: HeatLimitationEditor;
  view: View;
  world: WorldSize;
  width: number;
  height: number;
  /** Prefix of the layer's test ids: "<testId>-layer", "-area" (key: area id), "-draft-shape", "-handle". */
  testId?: string;
}) => {
  const { t } = useTranslation();
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef<number | null>(null);
  const hatchId = `${useId().replace(/:/g, '')}-cutout-hatch`;
  if (!editor.canEdit) {
    return null;
  }
  const { draft } = editor;
  const screen = (point: Point) => toScreen(view, ...toWorldPoint(point, world));
  const path = (points: Point[]) => points.map((point) => screen(point).join(',')).join(' ');

  const planPointAt = (event: PointerEvent): Point | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) {
      return null;
    }
    return toPlanPoint(toWorld(view, event.clientX - rect.left, event.clientY - rect.top), world);
  };

  const onHandleDown = (index: number) => (event: PointerEvent<SVGCircleElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragging.current = index;
  };
  const onHandleMove = (event: PointerEvent<SVGCircleElement>) => {
    if (dragging.current == null) {
      return;
    }
    const point = planPointAt(event);
    if (point) {
      editor.movePoint(dragging.current, point);
    }
  };
  const onHandleUp = (event: PointerEvent<SVGCircleElement>) => {
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <svg
      ref={svgRef}
      width={width}
      height={height}
      className="heat-limit-layer"
      aria-hidden={draft ? undefined : true}
      data-testid={childTestId(testId, 'layer')}
    >
      <defs>
        <pattern id={hatchId} width={8} height={8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1={0} y1={0} x2={0} y2={8} stroke={CUTOUT_COLOR} strokeWidth={1.5} strokeOpacity={0.45} />
        </pattern>
      </defs>
      {editor.areas
        .filter((area) => area.id !== draft?.id && isComplete(area))
        .map((area) => {
          const kind = kindOf(area);
          const [cx, cy] = screen(centroid(area.points));
          const color = kind === 'area' ? AREA_COLOR : kind === 'cutout' ? CUTOUT_COLOR : BARRIER_COLOR;
          return (
            <g key={area.id} data-testid={childTestId(testId, 'area')} data-test-key={area.id} data-kind={kind}>
              {kind === 'barrier' ? (
                <polyline
                  points={path(area.points)}
                  fill="none"
                  stroke={BARRIER_COLOR}
                  strokeWidth={3}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : (
                <polygon
                  points={path(area.points)}
                  fill={kind === 'cutout' ? `url(#${hatchId})` : 'none'}
                  stroke={color}
                  strokeWidth={1.5}
                  strokeDasharray="6 4"
                />
              )}
              {area.name && (
                <text
                  x={cx}
                  y={cy}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={600}
                  fill={color}
                  className="heat-limit-label"
                >
                  {area.name}
                </text>
              )}
            </g>
          );
        })}

      {draft && (
        <g data-testid={childTestId(testId, 'draft-shape')}>
          {draft.kind !== 'barrier' && isComplete(draft) ? (
            <polygon
              points={path(draft.points)}
              fill={DRAFT_COLOR}
              fillOpacity={0.15}
              stroke={DRAFT_COLOR}
              strokeWidth={2}
            />
          ) : (
            <polyline
              points={path(draft.points)}
              fill="none"
              stroke={DRAFT_COLOR}
              strokeWidth={draft.kind === 'barrier' ? 3 : 2}
              strokeLinecap="round"
            />
          )}
          {draft.points.map((point, index) => {
            const [x, y] = screen(point);
            return (
              <circle
                key={index}
                data-testid={childTestId(testId, 'handle')}
                data-test-key={index}
                cx={x}
                cy={y}
                r={HANDLE_RADIUS}
                fill="#ffffff"
                stroke={DRAFT_COLOR}
                strokeWidth={2}
                className="heat-limit-handle"
                onPointerDown={onHandleDown(index)}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  editor.removePoint(index);
                }}
              >
                <title>{t('heat_limit_handle_hint')}</title>
              </circle>
            );
          })}
        </g>
      )}
    </svg>
  );
};
