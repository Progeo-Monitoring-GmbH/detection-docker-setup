/** The key legend of HeatLimitationStage: the view and - for editors - the
 * areas or the limitation being drawn. */
import type { LegendGroup } from '../ui/CanvasKeyLegend';
import type { HeatLimitationKind } from './sensorHeatmapTypes';

/** The legend's title while drawing, per kind: [new, edited]. */
const DRAWING_TITLE: Record<HeatLimitationKind, [string, string]> = {
  area: ['Draw an area', 'Edit the area'],
  cutout: ['Draw a cut-out', 'Edit the cut-out'],
  barrier: ['Draw a hard border', 'Edit the hard border'],
};

/** The line under the drawing group, per kind. */
const DRAWING_NOTE: Record<HeatLimitationKind, string> = {
  area: 'Confirm stores the area - it needs at least 3 points.',
  cutout: 'Confirm stores the cut-out - no heat inside it; it needs at least 3 points.',
  barrier: 'Confirm stores the hard border - a line of at least 2 points the heat does not cross.',
};

/** The limitation being drawn (the editor's draft) - its kind and, once stored, its id. */
type Draft = { id: string | null; kind: HeatLimitationKind } | null;

const viewGroup = (drawing: boolean): LegendGroup => ({
  title: 'View',
  entries: [
    { keys: ['Drag'], label: 'Move the plan' },
    { keys: ['Ctrl', 'Scroll'], label: 'Zoom - or the buttons on the plan' },
    !drawing && { keys: ['Double-click'], label: 'Fit the plan again' },
  ],
});

const drawingGroup = (draft: NonNullable<Draft>, removing: boolean, canRectangle: boolean): LegendGroup => ({
  title: DRAWING_TITLE[draft.kind][draft.id ? 1 : 0],
  entries: [
    {
      keys: ['Click'],
      label: draft.id ? 'Add a point to the nearest edge' : 'Add a point',
      active: !removing,
    },
    canRectangle && { keys: ['Shift', 'Drag'], label: 'Draw it as a rectangle' },
    { keys: ['Drag'], label: 'Move a point (drag it)' },
    { keys: ['Double-click'], label: 'Remove a point' },
    { keys: ['D', 'Drag'], label: 'Remove the points in the dragged area', active: removing },
  ],
  note: DRAWING_NOTE[draft.kind],
});

const AREAS_GROUP: LegendGroup = {
  title: 'Areas',
  entries: [
    {
      keys: ['Click'],
      label: '"Create Heat-Limitation", "Cut out", "Hard border", or the pencil of one to edit it',
    },
  ],
};

export const stageLegendGroups = ({
  editor,
  proposing,
  removing,
  canRectangle,
}: {
  /** The editor (useHeatLimitationEditor): whether it may edit, the draft. */
  editor: { canEdit: boolean; draft: Draft };
  /** Whether detected areas are shown - nothing to edit then. */
  proposing: boolean;
  removing: boolean;
  canRectangle: boolean;
}): Array<LegendGroup | false> => {
  const { draft } = editor;
  return [
    viewGroup(draft != null),
    editor.canEdit && !proposing && (draft ? drawingGroup(draft, removing, canRectangle) : AREAS_GROUP),
  ];
};
