import { useEffect, useState } from 'react';
import { Badge, Button, Form, Spinner } from 'react-bootstrap';
import {
  ArrowUpRight,
  BoundingBox,
  ChatLeftText,
  ChevronLeft,
  ChevronRight,
  Trash,
  ZoomIn,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../components/ui/kit/PillButton';
import KeyHints from '../components/ui/KeyHints';
import useIsMobile from '../components/ui/useIsMobile';
import { formatDate } from './dateFormat';
import { NoteDoneMeta, NoteDoneToggle } from './ScreenReviewParts';
import { useScopeLabel } from './screenReviewHooks';
import {
  ACTION_COLORS,
  NOTE_ACTIONS,
  NOTE_SCOPES,
  needsComment,
  scopeOf,
  sliceHeightOf,
  type DraftShape,
  type NoteAction,
  type NoteScope,
  type ScreenDevice,
  type ScreenImage,
  type ScreenNote,
} from './screenReview';

/* The parts of the screenshot editor (ScreenEditor.tsx): pager, tools, note form and list. */

export type Tool = 'arrow' | 'area' | 'note';

/** The smallest parts (px) - the size slider's start. */
export const MIN_PART_HEIGHT = 200;
/** The largest parts: this times the page's own size (200 %) - for details. */
const MAX_ZOOM = 2;

/**
 * The parts' size: at first only as tall as lets two parts stand side by
 * side (an arrow can run from one to the next), at most the window's
 * height - the size slider and Ctrl + wheel (useScreenZoom) enlarge them up
 * to MAX_ZOOM times the page's size, the dialog scrolls then.
 */
export const usePartHeight = (image: ScreenImage) => {
  const windowHeight = () => Math.max(300, window.innerHeight - 190);
  const [fitHeight, setFitHeight] = useState(windowHeight);
  const [partHeight, setPartHeight] = useState(() => {
    const width = Math.max(
      300,
      window.innerWidth - (window.innerWidth > 900 ? 420 : 48),
    );
    const twoParts = (((width - 16) / 2) * sliceHeightOf(image)) / image.width;
    return Math.round(Math.min(windowHeight(), Math.max(280, twoParts)));
  });
  useEffect(() => {
    const resize = () => setFitHeight(windowHeight());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const maxPartHeight = Math.max(
    fitHeight,
    Math.round(MAX_ZOOM * sliceHeightOf(image)),
  );
  return {
    maxPartHeight,
    // Paged on to a screenshot with smaller pages: within its own maximum.
    partHeight: Math.min(partHeight, maxPartHeight),
    setPartHeight,
  };
};

/** Previous / next screenshot and the position in the filtered list (index -1: no longer in it). */
export const EditorPager = ({
  unsaved,
  position,
  canStep,
  onStep,
}: {
  unsaved: boolean;
  position: { index: number; total: number };
  canStep: (step: -1 | 1) => boolean;
  onStep: (step: -1 | 1) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="screen-editor-pager"
      title={unsaved ? t('screens_step_unsaved') : undefined}
    >
      <Button
        size="sm"
        variant="outline-secondary"
        onClick={() => onStep(-1)}
        disabled={unsaved || !canStep(-1)}
        aria-label={t('screens_previous')}
        title={t('screens_previous')}
        data-testid="screen-editor-previous"
      >
        <ChevronLeft />
      </Button>
      <span className="small text-muted" data-testid="screen-editor-position">
        {t('screens_position', {
          number: position.index >= 0 ? position.index + 1 : '–',
          total: position.total,
        })}
      </span>
      <Button
        size="sm"
        variant="outline-secondary"
        onClick={() => onStep(1)}
        disabled={unsaved || !canStep(1)}
        aria-label={t('screens_next')}
        title={t('screens_next')}
        data-testid="screen-editor-next"
      >
        <ChevronRight />
      </Button>
    </div>
  );
};

type EditorToolsProps = {
  tool: Tool | null;
  draft: DraftShape | null;
  onPickTool: (tool: Tool) => void;
  /** The lens is on. */
  lens: boolean;
  onToggleLens: () => void;
  partHeight: number;
  maxPartHeight: number;
  /** The parts' size against the page's own (1: 100 %). */
  zoom: number;
  onPartHeight: (height: number) => void;
  unsaved: boolean;
};

/** The drawing tools, the lens, the size slider and the hints (tool, keys or swipes). */
export const EditorTools = ({
  tool,
  draft,
  onPickTool,
  lens,
  onToggleLens,
  partHeight,
  maxPartHeight,
  zoom,
  onPartHeight,
  unsaved,
}: EditorToolsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <div
        className="screen-editor-tools"
        role="group"
        aria-label={t('screens_tools')}
      >
        <PillButton
          label={t('screens_tool_arrow')}
          icon={<ArrowUpRight />}
          active={tool === 'arrow'}
          onClick={() => onPickTool('arrow')}
          testId="screen-tool-arrow"
        />
        <PillButton
          label={t('screens_tool_area')}
          icon={<BoundingBox />}
          active={tool === 'area'}
          onClick={() => onPickTool('area')}
          testId="screen-tool-area"
        />
        <PillButton
          label={t('screens_tool_note')}
          icon={<ChatLeftText />}
          active={draft?.kind === 'note'}
          onClick={() => onPickTool('note')}
          testId="screen-tool-note"
        />
        <PillButton
          label={t('screens_tool_lens')}
          icon={<ZoomIn />}
          active={lens}
          onClick={onToggleLens}
          testId="screen-tool-lens"
        />
      </div>
      <Form.Group controlId="screen-editor-size">
        <Form.Label className="small mb-0">
          {t('screens_size')}{' '}
          <span className="fw-semibold" data-testid="screen-editor-zoom">
            {Math.round(zoom * 100)} %
          </span>
        </Form.Label>
        <Form.Range
          min={MIN_PART_HEIGHT}
          max={maxPartHeight}
          step={10}
          value={partHeight}
          onChange={(event) => onPartHeight(Number(event.target.value))}
          data-testid="screen-editor-size"
        />
        <Form.Text className="d-block mt-0">{t('screens_scaled_hint')}</Form.Text>
      </Form.Group>
      {tool && (
        <div className="small text-muted">{t(`screens_tool_hint_${tool}`)}</div>
      )}
      {lens && (
        <div className="small text-muted" data-testid="screen-lens-hint">
          {t('screens_tool_hint_lens')}
        </div>
      )}
      <EditorHints unsaved={unsaved} />
    </>
  );
};

/** Swipes on touch screens, else the keys - inactive while a comment is written. */
const EditorHints = ({ unsaved }: { unsaved: boolean }) => {
  const { t } = useTranslation();
  const touch = useIsMobile('(pointer: coarse)');
  if (touch) {
    return <div className="small text-muted">{t('screens_editor_swipe_hint')}</div>;
  }
  return (
    <KeyHints
      title={t('screens_keys_title')}
      active={!unsaved}
      inactiveNote={t('screens_step_unsaved')}
      hints={[
        {
          id: 'screens-editor-step',
          keys: ['←/→'],
          label: t('screens_key_step'),
        },
        { id: 'screens-editor-lens', keys: ['L'], label: t('screens_key_lens') },
        { keys: ['Esc'], label: t('screens_key_close') },
      ]}
    />
  );
};

type NoteFormProps = {
  action: NoteAction;
  onAction: (action: NoteAction) => void;
  comment: string;
  onComment: (comment: string) => void;
  scope: NoteScope;
  onScope: (scope: NoteScope) => void;
  device: ScreenDevice;
  saveable: boolean;
  busy: boolean;
  onCancel: () => void;
  onSave: () => void;
};

/** What to do (action), the comment and where it applies (scope). */
export const NoteForm = ({
  action,
  onAction,
  comment,
  onComment,
  scope,
  onScope,
  device,
  saveable,
  busy,
  onCancel,
  onSave,
}: NoteFormProps) => {
  const { t } = useTranslation();
  const scopeLabel = useScopeLabel();
  return (
    <div className="screen-note-form" data-testid="screen-note-form">
      <Form.Label className="small fw-semibold mb-1">
        {t('screens_action_label')}
      </Form.Label>
      <div className="screen-note-actions">
        {NOTE_ACTIONS.map((value) => (
          <button
            key={value}
            type="button"
            className={`screen-note-action${value === action ? ' screen-note-action--active' : ''}`}
            style={{
              borderColor: ACTION_COLORS[value],
              ...(value === action
                ? { backgroundColor: ACTION_COLORS[value] }
                : {}),
            }}
            onClick={() => onAction(value)}
            data-testid="screen-note-action"
            data-test-key={value}
          >
            {t(`screens_action_${value}`)}
          </button>
        ))}
      </div>
      <Form.Control
        as="textarea"
        rows={4}
        value={comment}
        maxLength={5000}
        placeholder={t('screens_comment_placeholder')}
        onChange={(event) => onComment(event.target.value)}
        required={needsComment(action)}
        autoFocus
        data-testid="screen-note-comment"
      />
      {!saveable && (
        <div
          className="small screen-note-required"
          data-testid="screen-note-comment-required"
        >
          {t('screens_comment_required', {
            action: t(`screens_action_${action}`),
          })}
        </div>
      )}
      <Form.Group controlId="screen-note-scope">
        <Form.Label className="small fw-semibold mb-1">
          {t('screens_scope_label')}
        </Form.Label>
        <Form.Select
          size="sm"
          value={scope}
          onChange={(event) => onScope(event.target.value as NoteScope)}
          data-testid="screen-note-scope"
        >
          {NOTE_SCOPES.map((value) => (
            <option key={value} value={value}>
              {scopeLabel(value, device)}
            </option>
          ))}
        </Form.Select>
      </Form.Group>
      <div className="d-flex gap-2 justify-content-end">
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={onCancel}
          disabled={busy}
        >
          {t('screens_cancel')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          onClick={onSave}
          disabled={busy || !saveable}
          data-testid="screen-note-save"
        >
          {busy && <Spinner size="sm" animation="border" className="me-1" />}
          {t('screens_save')}
        </Button>
      </div>
    </div>
  );
};

type NoteListProps = {
  notes: ScreenNote[];
  editingId: number | null;
  device: ScreenDevice;
  onEdit: (id: number) => void;
  onToggleDone: (note: ScreenNote) => void;
  onAskDelete: (note: ScreenNote) => void;
};

/** A comment's text: its action and kind, where it applies (when not just this screen), the comment. */
const NoteText = ({ note, device }: { note: ScreenNote; device: ScreenDevice }) => {
  const { t } = useTranslation();
  const scopeLabel = useScopeLabel();
  const scope = scopeOf(note);
  return (
    <span className="screen-note-text">
      <strong>{t(`screens_action_${note.action}`)}</strong>
      <span className="text-muted"> · {t(`screens_kind_${note.kind}`)}</span>
      {scope !== 'screen' && (
        <Badge bg="info" className="ms-1" data-testid="screen-note-scope-badge">
          {scopeLabel(scope, device)}
        </Badge>
      )}
      <span className="d-block">{note.comment || '–'}</span>
    </span>
  );
};

/** One comment: number in its action's colour, text, author, done state. */
const NoteItem = ({
  note,
  index,
  editingId,
  device,
  onEdit,
  onToggleDone,
  onAskDelete,
}: Omit<NoteListProps, 'notes'> & { note: ScreenNote; index: number }) => {
  const { t } = useTranslation();
  return (
    <li
      className={`screen-note${note.id === editingId ? ' screen-note--selected' : ''}${note.done ? ' screen-note--done' : ''}`}
      data-testid="screen-note"
      data-test-key={note.id}
    >
      <button
        type="button"
        className="screen-note-body"
        onClick={() => onEdit(note.id)}
      >
        <span
          className="screen-note-number"
          style={{ backgroundColor: ACTION_COLORS[note.action] }}
        >
          {index + 1}
        </span>
        <span>
          <NoteText note={note} device={device} />
          <span className="d-block small text-muted">
            {note.author_name ?? '–'} · {formatDate(note.created)}
          </span>
          <NoteDoneMeta note={note} />
        </span>
      </button>
      <NoteDoneToggle note={note} onToggle={() => onToggleDone(note)} />
      <button
        type="button"
        className="screen-note-delete"
        onClick={() => onAskDelete(note)}
        title={t('screens_delete_note')}
        aria-label={t('screens_delete_note')}
        data-testid="screen-note-delete"
      >
        <Trash />
      </button>
    </li>
  );
};

/** The screenshot's comments, numbered as on the screenshot. */
export const NoteList = ({ notes, ...rest }: NoteListProps) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="screen-notes-title">{t('screens_notes_title')}</div>
      {notes.length === 0 ? (
        <div className="small text-muted">{t('screens_no_notes')}</div>
      ) : (
        <ol className="screen-notes" data-testid="screen-notes">
          {notes.map((note, index) => (
            <NoteItem key={note.id} note={note} index={index} {...rest} />
          ))}
        </ol>
      )}
    </>
  );
};
