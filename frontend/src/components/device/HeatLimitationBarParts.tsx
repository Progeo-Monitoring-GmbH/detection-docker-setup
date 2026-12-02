import { Button, Form } from 'react-bootstrap';
import { ArrowCounterclockwise, Check2, Copy, PencilSquare, PlusLg, Scissors, SlashLg, Trash, XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import FloatingActionBar from '../ui/kit/FloatingActionBar';
import { isComplete, kindOf, limitationLabel } from './heatLimitations';
import type { HeatLimitation, HeatLimitationKind } from './sensorHeatmapTypes';
import type { HeatLimitationEditor } from './HeatLimitationEditor';

/** The i18n key of the floating bar's message, per kind being drawn. */
const FLOATING_KEY: Record<HeatLimitationKind, string> = {
  area: 'heat_limit_floating',
  cutout: 'heat_limit_floating_cutout',
  barrier: 'heat_limit_floating_barrier',
};

type Draft = NonNullable<HeatLimitationEditor['draft']>;

/** Confirm / Cancel float at the bottom of the window - found at once. */
const DraftFloatingBar = ({ editor, draft, testId }: { editor: HeatLimitationEditor; draft: Draft; testId: string }) => {
  const { t } = useTranslation();
  const enough = isComplete(draft);
  const message = t(FLOATING_KEY[draft.kind], { count: draft.points.length });
  return (
    <FloatingActionBar
      message={draft.name ? `“${draft.name}”: ${message}` : message}
      detail={enough ? undefined : t(draft.kind === 'barrier' ? 'heat_limit_floating_more_barrier' : 'heat_limit_floating_more')}
      actions={[
        {
          label: t('heat_limit_cancel'),
          variant: 'secondary',
          icon: <XLg aria-hidden />,
          disabled: editor.busy,
          onClick: editor.cancel,
          testId: childTestId(testId, 'cancel'),
        },
        {
          label: t('heat_limit_confirm'),
          icon: <Check2 aria-hidden />,
          busy: editor.busy,
          disabled: !enough,
          onClick: editor.confirm,
          testId: childTestId(testId, 'confirm'),
        },
      ]}
      testId={childTestId(testId, 'floating')}
    />
  );
};

/** While drawing: the name, the hint, "Undo" (a new limitation) and the floating Confirm / Cancel. */
export const HeatLimitationDraftBar = ({
  editor,
  draft,
  testId,
}: {
  editor: HeatLimitationEditor;
  draft: Draft;
  testId: string;
}) => {
  const { t } = useTranslation();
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
        {draft.kind !== 'barrier' && ` ${t('heat_limit_hint_rect')}`}
      </span>
      {!draft.id && (
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={editor.undoPoint}
          disabled={editor.busy || draft.points.length === 0}
          data-testid={childTestId(testId, 'undo')}
        >
          <ArrowCounterclockwise className="me-1" />
          {t('heat_limit_undo')}
        </Button>
      )}
      <DraftFloatingBar editor={editor} draft={draft} testId={testId} />
    </div>
  );
};

/** "Create Heat-Limitation", "Cut out", "Hard border" and "Copy from existing project". */
export const HeatLimitationStartButtons = ({
  editor,
  onCopy,
  testId,
}: {
  editor: HeatLimitationEditor;
  onCopy: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const { busy } = editor;
  return (
    <>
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
        onClick={onCopy}
        disabled={busy}
        data-testid={childTestId(testId, 'copy')}
      >
        <Copy className="me-1" />
        {t('heat_limit_copy')}
      </Button>
    </>
  );
};

/** One saved limitation: its kind's icon, its label, edit and delete (asks first, `onDelete`). */
export const HeatLimitationChip = ({
  editor,
  area,
  onDelete,
  testId,
}: {
  editor: HeatLimitationEditor;
  area: HeatLimitation;
  onDelete: (area: HeatLimitation) => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const kind = kindOf(area);
  return (
    <span
      className={`heat-limit-chip heat-limit-chip--${kind} d-inline-flex align-items-center gap-1 small border rounded-pill ps-2 pe-1`}
      data-testid={childTestId(testId, 'chip')}
      data-test-key={area.id}
      data-kind={kind}
    >
      {kind === 'cutout' && <Scissors aria-hidden />}
      {kind === 'barrier' && <SlashLg aria-hidden />}
      {limitationLabel(editor.areas, area, t)}
      <Button
        size="sm"
        variant="link"
        className="p-0 px-1"
        title={t('heat_limit_edit')}
        aria-label={t('heat_limit_edit')}
        onClick={() => editor.edit(area)}
        disabled={editor.busy}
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
        onClick={() => onDelete(area)}
        disabled={editor.busy}
        data-testid={childTestId(testId, 'delete')}
        data-test-key={area.id}
      >
        <Trash />
      </Button>
    </span>
  );
};
