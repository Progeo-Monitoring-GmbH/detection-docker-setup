import { useState } from 'react';
import type { WorldSize } from './heatmapCanvas';
import { isComplete, kindOf, minPoints, nearestEdge, toWorldPoint, type Point } from './heatLimitations';
import type { HeatLimitation, HeatLimitationKind } from './sensorHeatmapTypes';

/** The limitation being drawn: a new one (id null) or a copy of an existing one. */
type HeatLimitationDraft = { id: string | null; name: string; points: Point[]; kind: HeatLimitationKind };

/**
 * The areas as the heat field is clipped right now: the draft (once it is
 * an area) in place of the one it edits.
 */
export const previewAreas = (areas: HeatLimitation[], draft: HeatLimitationDraft | null): HeatLimitation[] => {
  if (!draft || !isComplete(draft)) {
    return areas;
  }
  const preview = { id: draft.id ?? '__draft__', name: draft.name, points: draft.points, kind: draft.kind };
  return draft.id ? areas.map((area) => (area.id === draft.id ? preview : area)) : [...areas, preview];
};

/** A click on the plan: a new limitation grows at its end, an existing one
 * gets the point in its nearest edge (a hard border: of its open line). */
const withAddedPoint = (draft: HeatLimitationDraft | null, points: Point[], point: Point, world: WorldSize) => {
  if (!draft?.id || points.length < minPoints(draft.kind)) {
    return [...points, point];
  }
  const worldPoints = points.map((p) => toWorldPoint(p, world));
  const { index } = nearestEdge(worldPoints, toWorldPoint(point, world), draft.kind !== 'barrier');
  return [...points.slice(0, index + 1), point, ...points.slice(index + 1)];
};

/** The rectangle with these two opposite corners (plan positions), clockwise from the top left. */
const rectanglePoints = ([x0, y0]: Point, [x1, y1]: Point): Point[] => [
  [Math.min(x0, x1), Math.min(y0, y1)],
  [Math.max(x0, x1), Math.min(y0, y1)],
  [Math.max(x0, x1), Math.max(y0, y1)],
  [Math.min(x0, x1), Math.max(y0, y1)],
];

/**
 * The limitation being drawn on plan `planId` and the changes to it (part of
 * useHeatLimitationEditor). The draft belongs to the plan it was started on.
 */
export const useHeatLimitationDraft = (planId: number | null, canEdit: boolean) => {
  const [drawn, setDrawn] = useState<{ planId: number | null; draft: HeatLimitationDraft } | null>(null);
  // Another plan (or no editing): whatever was drawn belonged to the previous one.
  const draft = canEdit && drawn?.planId === planId ? drawn.draft : null;
  const setDraft = (
    change: HeatLimitationDraft | null | ((current: HeatLimitationDraft | null) => HeatLimitationDraft | null),
  ) =>
    setDrawn((current) => {
      const next = typeof change === 'function' ? change(current?.planId === planId ? current.draft : null) : change;
      return next ? { planId, draft: next } : null;
    });
  const updatePoints = (change: (points: Point[]) => Point[]) =>
    setDraft((current) => (current ? { ...current, points: change(current.points) } : current));

  return {
    draft,
    setDraft,
    /** Draws a new limitation of `kind` (default: an area). */
    start: (kind: HeatLimitationKind = 'area') => setDraft({ id: null, name: '', points: [], kind }),
    edit: (area: HeatLimitation) =>
      setDraft({ id: area.id, name: area.name ?? '', points: [...area.points], kind: kindOf(area) }),
    cancel: () => setDraft(null),
    setName: (name: string) => setDraft((current) => (current ? { ...current, name } : current)),
    addPoint: (point: Point, world: WorldSize) =>
      updatePoints((points) => withAddedPoint(draft, points, point, world)),
    /** Shift + drag: the area / cut-out becomes the dragged rectangle (plan
     * positions of two opposite corners). */
    setRectangle: (from: Point, to: Point) => updatePoints(() => rectanglePoints(from, to)),
    movePoint: (index: number, point: Point) =>
      updatePoints((points) => points.map((p, i) => (i === index ? point : p))),
    removePoint: (index: number) => updatePoints((points) => points.filter((_, i) => i !== index)),
    /** D + drag: removes the draft's points with these indices. */
    removePoints: (indices: number[]) => {
      const gone = new Set(indices);
      updatePoints((points) => points.filter((_, i) => !gone.has(i)));
    },
    undoPoint: () => updatePoints((points) => points.slice(0, -1)),
  };
};
