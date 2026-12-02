import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import HeatLimitationCopyPicker from './HeatLimitationCopyPicker';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import { toScreen, type View, type WorldSize } from './heatmapCanvas';
import { isComplete, toWorldPoint, type Point } from './heatLimitations';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';
import { previewAreas, useHeatLimitationDraft } from './useHeatLimitationDraft';
import { useHeatLimitationRequests, useSavedHeatLimitations } from './useHeatLimitationRequests';
import { HeatLimitationChip, HeatLimitationDraftBar, HeatLimitationStartButtons } from './HeatLimitationBarParts';
import { CutoutHatch, DraftLimitationShape, SavedLimitationShape } from './HeatLimitationLayerParts';
import './HeatLimitationEditor.css';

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
  const planId = plan?.id ?? null;
  const locationId = plan?.location_id ?? null;
  const canEdit = editable && planId != null && locationId != null;
  const { setDraft, ...drawing } = useHeatLimitationDraft(planId, canEdit);
  const { draft } = drawing;
  const { areas, remember } = useSavedHeatLimitations(plans, plan, onChange);
  const { busy, post, copyAreas, replaceAreas } = useHeatLimitationRequests({
    planId,
    locationId,
    remember,
    clearDraft: () => setDraft(null),
  });
  /** The areas as the heat field is clipped right now (the draft in place of the one it edits). */
  const shownAreas = useMemo(() => previewAreas(areas, draft), [areas, draft]);

  return {
    areas,
    shownAreas,
    busy,
    canEdit,
    ...drawing,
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
  if (editor.draft) {
    return <HeatLimitationDraftBar editor={editor} draft={editor.draft} testId={testId} />;
  }

  return (
    <>
      <div className="d-flex flex-wrap align-items-center gap-2" data-testid={childTestId(testId, 'bar')}>
        <HeatLimitationStartButtons editor={editor} onCopy={() => setCopyOpen(true)} testId={testId} />
        {editor.areas.map((area) => (
          <HeatLimitationChip key={area.id} editor={editor} area={area} onDelete={setDeleting} testId={testId} />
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
  const svgRef = useRef<SVGSVGElement>(null);
  const hatchId = `${useId().replace(/:/g, '')}-cutout-hatch`;
  if (!editor.canEdit) {
    return null;
  }
  const { draft } = editor;
  const screen = (point: Point) => toScreen(view, ...toWorldPoint(point, world));
  const projection = { screen, path: (points: Point[]) => points.map((point) => screen(point).join(',')).join(' ') };

  return (
    <svg
      ref={svgRef}
      width={width}
      height={height}
      className="heat-limit-layer"
      aria-hidden={draft ? undefined : true}
      data-testid={childTestId(testId, 'layer')}
    >
      <CutoutHatch id={hatchId} />
      {editor.areas
        .filter((area) => area.id !== draft?.id && isComplete(area))
        .map((area) => (
          <SavedLimitationShape key={area.id} area={area} projection={projection} hatchId={hatchId} testId={testId} />
        ))}

      {draft && (
        <DraftLimitationShape
          editor={editor}
          draft={draft}
          projection={projection}
          view={view}
          world={world}
          svgRef={svgRef}
          testId={testId}
        />
      )}
    </svg>
  );
};
