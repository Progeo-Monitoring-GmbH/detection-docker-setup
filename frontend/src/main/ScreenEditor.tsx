import { useEffect, useState } from 'react';
import { Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { announceKey } from '../components/ui/KeyHints';
import {
  useKeyNavigation,
  useTouchSwipe,
} from '../components/ui/useDirectionalNavigation';
import { LENS_ZOOM } from './StitchedLens';
import StitchedScreenshot from './StitchedScreenshot';
import ScreenLocation from './ScreenLocation';
import { useScreenZoom } from './useScreenZoom';
import { ImageBadges } from './ScreenReviewParts';
import {
  useNoteRequests,
  useScreenshotSrc,
  type NotesUpdate,
} from './screenReviewHooks';
import {
  EditorPager,
  EditorTools,
  MIN_PART_HEIGHT,
  NoteForm,
  NoteList,
  usePartHeight,
  type Tool,
} from './ScreenEditorParts';
import {
  canSaveNote,
  defaultAction,
  scopeOf,
  sliceHeightOf,
  type DraftShape,
  type NoteAction,
  type NoteScope,
  type ScreenImage,
  type ScreenNote,
} from './screenReview';

/**
 * The note form of the editor: a new shape (draft, done) or a note picked
 * to change, with its action, comment and scope - and saving it.
 */
const useNoteForm = (
  run: string,
  image: ScreenImage,
  notes: ScreenNote[],
  onNotes: NotesUpdate,
) => {
  const requests = useNoteRequests(run, onNotes);
  const [tool, setTool] = useState<Tool | null>(null);
  const [draft, setDraft] = useState<DraftShape | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [action, setAction] = useState<NoteAction>('select');
  const [comment, setComment] = useState('');
  const [scope, setScope] = useState<NoteScope>('screen');
  const [busy, setBusy] = useState(false);
  // The comment whose delete waits for its ConfirmDialog.
  const [askDelete, setAskDelete] = useState<ScreenNote | null>(null);

  const resetForm = () => {
    setDraft(null);
    setFormOpen(false);
    setEditingId(null);
    setComment('');
    setScope('screen');
  };

  // Another screenshot (paged on): no tool, draft or form of the last one.
  const [shownFile, setShownFile] = useState(image.file);
  if (shownFile !== image.file) {
    setShownFile(image.file);
    setTool(null);
    setAskDelete(null);
    resetForm();
  }

  const pickTool = (next: Tool) => {
    resetForm();
    if (next === 'note') {
      setTool(null);
      setDraft({ kind: 'note', geometry: null });
      setAction('select');
      setFormOpen(true);
      return;
    }
    setTool((current) => (current === next ? null : next));
  };

  const onDraft = (shape: DraftShape | null, done: boolean) => {
    setDraft(shape);
    if (done && shape) {
      setTool(null);
      setAction(defaultAction(shape.kind));
      setEditingId(null);
      setFormOpen(true);
    }
  };

  const editNote = (id: number) => {
    const note = notes.find((entry) => entry.id === id);
    if (!note) {
      return;
    }
    setTool(null);
    setDraft(null);
    setEditingId(id);
    setAction(note.action);
    setComment(note.comment);
    setScope(scopeOf(note));
    setFormOpen(true);
  };

  // Move and question need a comment (where to? what?) - the backend refuses them empty.
  const saveable = canSaveNote(action, comment);
  const save = () => {
    if (!saveable) {
      return;
    }
    setBusy(true);
    const done = () => {
      setBusy(false);
      resetForm();
    };
    const failed = () => setBusy(false);
    if (editingId != null) {
      requests.patch(editingId, { action, comment, scope }, done, failed);
    } else if (draft) {
      requests.create(
        {
          image: image.file,
          kind: draft.kind,
          geometry: draft.geometry,
          action,
          comment,
          scope,
        },
        done,
        failed,
      );
    }
  };

  const remove = (id: number) =>
    requests.remove(id, () => {
      if (editingId === id) {
        resetForm();
      }
    });

  const toggleDone = (note: ScreenNote) =>
    requests.patch(note.id, { done: !note.done });

  return {
    tool,
    draft,
    formOpen,
    editingId,
    action,
    setAction,
    comment,
    setComment,
    scope,
    setScope,
    busy,
    askDelete,
    setAskDelete,
    saveable,
    // Paging on drops a comment being written: not while one is.
    unsaved: draft !== null || formOpen || askDelete !== null,
    resetForm,
    pickTool,
    onDraft,
    editNote,
    save,
    remove,
    toggleDone,
  };
};

/**
 * Paging on with the keys ←/→ and swipes - not while a comment is being
 * written (`unsaved`). Returns the step for the pager's buttons.
 */
const useEditorStepping = (
  imageElement: HTMLDivElement | null,
  unsaved: boolean,
  noTool: boolean,
  canStep: (step: -1 | 1) => boolean,
  onStep: (step: -1 | 1) => void,
) => {
  const step = (direction: -1 | 1) => {
    if (!unsaved && canStep(direction)) {
      onStep(direction);
      announceKey('screens-editor-step');
    }
  };
  useKeyNavigation({ left: () => step(-1), right: () => step(1) }, !unsaved, {
    inDialog: true,
  });
  // A swipe across the screenshot - once its parts are scrolled to that
  // end (the strip scrolls first). Not while drawing: that is a drag too.
  useTouchSwipe(
    imageElement,
    (direction, { scrolled }) => {
      if (!scrolled && (direction === 'left' || direction === 'right')) {
        step(direction === 'right' ? 1 : -1);
      }
    },
    !unsaved && noTool,
  );
  return step;
};

/** Asks before a comment is deleted - inside the modal, so it stands above it. */
const DeleteNoteDialog = ({
  note,
  notes,
  screen,
  onDelete,
  onClose,
}: {
  note: ScreenNote | null;
  notes: ScreenNote[];
  screen: string;
  onDelete: (id: number) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show={note !== null}
      title={t('screens_delete_note')}
      message={
        note
          ? t('screens_delete_note_confirm', {
              number: notes.findIndex((entry) => entry.id === note.id) + 1,
              comment: note.comment || '-',
              screen,
            })
          : ''
      }
      confirmLabel={t('screens_delete_note')}
      cancelLabel={t('screens_cancel')}
      onConfirm={() => {
        if (note) {
          onDelete(note.id);
        }
        onClose();
      }}
      onCancel={onClose}
      testId="screen-note-delete-dialog"
    />
  );
};

/**
 * The screenshot large, with the drawing tools and its comments - and a
 * pager over the gallery's screenshots (keys ←/→, swipes, the header's
 * arrows): `position` its place in the filtered list (index -1: no longer
 * in it), `onStep` to the previous (-1) or next (1) one.
 */
const ScreenEditor = ({
  run,
  image,
  notes,
  cache,
  position,
  canStep,
  onStep,
  onClose,
  onNotes,
}: {
  run: string;
  image: ScreenImage;
  notes: ScreenNote[];
  cache: Map<string, string>;
  position: { index: number; total: number };
  canStep: (step: -1 | 1) => boolean;
  onStep: (step: -1 | 1) => void;
  onClose: () => void;
  onNotes: NotesUpdate;
}) => {
  const { src, failed } = useScreenshotSrc(cache, run, image.file, true);
  const [imageElement, setImageElement] = useState<HTMLDivElement | null>(null);
  const { maxPartHeight, partHeight, setPartHeight } = usePartHeight(image);
  const form = useNoteForm(run, image, notes, onNotes);
  const { tool, unsaved } = form;
  // The lens' magnification; null: off. It stays on while paging.
  const [lens, setLens] = useState<number | null>(null);
  const toggleLens = () =>
    setLens((current) => (current === null ? LENS_ZOOM.initial : null));
  useKeyNavigation(
    {
      keys: {
        l: () => {
          toggleLens();
          announceKey('screens-editor-lens');
        },
      },
    },
    true,
    { inDialog: true },
  );
  useScreenZoom({
    element: imageElement,
    partHeight,
    setPartHeight,
    minPartHeight: MIN_PART_HEIGHT,
    maxPartHeight,
    lens,
    setLens,
  });

  // Another screenshot (paged on) shows from its start - the dialog stays,
  // its scroll positions too.
  useEffect(() => {
    imageElement?.querySelector('.stitched')?.scrollTo({ left: 0 });
    imageElement?.closest('.modal-body')?.scrollTo({ top: 0 });
  }, [image.file, imageElement]);

  const step = useEditorStepping(
    imageElement,
    unsaved,
    // A finger on the parts draws or moves the lens then - no swipe.
    tool === null && lens === null,
    canStep,
    onStep,
  );

  return (
    <Modal show fullscreen onHide={onClose} data-testid="screen-editor">
      <Modal.Header closeButton>
        <Modal.Title className="screen-editor-title">
          {image.action}
          <ScreenLocation image={image} />
          <ImageBadges image={image} notes={notes} />
        </Modal.Title>
        <EditorPager
          unsaved={unsaved}
          position={position}
          canStep={canStep}
          onStep={step}
        />
      </Modal.Header>
      <Modal.Body className="screen-editor">
        <div className="screen-editor-image" ref={setImageElement}>
          {!src && (
            <div className="screen-editor-loading">
              <Spinner animation="border" size="sm" />
            </div>
          )}
          <StitchedScreenshot
            src={src}
            failed={failed}
            image={image}
            partHeight={partHeight}
            notes={notes}
            selectedNoteId={form.editingId}
            onSelectNote={form.editNote}
            tool={tool === 'note' ? null : tool}
            lens={lens}
            draft={form.draft}
            onDraft={form.onDraft}
            testId="screen-editor-parts"
          />
        </div>
        <aside className="screen-editor-side">
          <EditorTools
            tool={tool}
            draft={form.draft}
            onPickTool={form.pickTool}
            lens={lens !== null}
            onToggleLens={toggleLens}
            partHeight={partHeight}
            maxPartHeight={maxPartHeight}
            zoom={partHeight / sliceHeightOf(image)}
            onPartHeight={setPartHeight}
            unsaved={unsaved}
          />

          {form.formOpen && (
            <NoteForm
              action={form.action}
              onAction={form.setAction}
              comment={form.comment}
              onComment={form.setComment}
              scope={form.scope}
              onScope={form.setScope}
              device={image.device}
              saveable={form.saveable}
              busy={form.busy}
              onCancel={form.resetForm}
              onSave={form.save}
            />
          )}

          <NoteList
            notes={notes}
            editingId={form.editingId}
            device={image.device}
            onEdit={form.editNote}
            onToggleDone={form.toggleDone}
            onAskDelete={form.setAskDelete}
          />
        </aside>
        {/* Inside the modal, so it stands above it. */}
        <DeleteNoteDialog
          note={form.askDelete}
          notes={notes}
          screen={image.action}
          onDelete={form.remove}
          onClose={() => form.setAskDelete(null)}
        />
      </Modal.Body>
    </Modal>
  );
};

export default ScreenEditor;
