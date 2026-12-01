import { useState } from 'react';
import { Badge, Form } from 'react-bootstrap';
import { Pencil, Trash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { formatDate } from './dateFormat';
import { NoteDoneMeta, NoteDoneToggle } from './ScreenReviewParts';
import { useNoteRequests, type NotesUpdate } from './screenReviewHooks';
import { canSaveNote, isOpenNote, type ScreenNote } from './screenReview';

/** A general note being written (id null) or changed. */
export type GeneralDraft = { id: number | null; comment: string };

/**
 * The run's general notes (image "": the whole run or the review tool) -
 * listed with edit / done / delete - and the dialog that writes one
 * (`draft`, opened by the toolbar's "General note" or an entry's edit).
 */
const GeneralNotes = ({
  run,
  notes,
  onNotes,
  draft,
  onDraft,
}: {
  run: string;
  notes: ScreenNote[];
  onNotes: NotesUpdate;
  draft: GeneralDraft | null;
  onDraft: (draft: GeneralDraft | null) => void;
}) => {
  const { t } = useTranslation();
  const requests = useNoteRequests(run, onNotes);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState<ScreenNote | null>(null);
  const saveable = draft !== null && canSaveNote('general', draft.comment);
  const open = notes.filter(isOpenNote).length;

  const save = () => {
    if (!draft || !saveable) {
      return;
    }
    setBusy(true);
    const done = () => {
      setBusy(false);
      onDraft(null);
    };
    const failed = () => setBusy(false);
    if (draft.id != null) {
      requests.patch(draft.id, { comment: draft.comment }, done, failed);
    } else {
      requests.create(
        {
          image: '',
          kind: 'note',
          action: 'general',
          comment: draft.comment,
          scope: 'all',
        },
        done,
        failed,
      );
    }
  };

  return (
    <>
      {notes.length > 0 && (
        <section
          className="screen-general"
          data-testid="screens-general-notes"
        >
          <div className="screen-notes-title">
            {t('screens_general_title')}{' '}
            <Badge bg={open > 0 ? 'warning' : 'success'} text={open > 0 ? 'dark' : undefined}>
              {open > 0
                ? t('screens_notes_count', { count: open })
                : t('screens_notes_done_count', { count: notes.length })}
            </Badge>
          </div>
          <ul className="screen-notes">
            {notes.map((note) => (
              <li
                key={note.id}
                className={`screen-note${note.done ? ' screen-note--done' : ''}`}
                data-testid="screens-general-note-item"
                data-test-key={note.id}
              >
                <span className="screen-note-body">
                  <span>
                    <span className="screen-note-text d-block">
                      {note.comment || '–'}
                    </span>
                    <span className="d-block small text-muted">
                      {note.author_name ?? '–'} · {formatDate(note.created)}
                    </span>
                    <NoteDoneMeta note={note} />
                  </span>
                </span>
                <button
                  type="button"
                  className="screen-note-edit"
                  onClick={() => onDraft({ id: note.id, comment: note.comment })}
                  title={t('screens_general_edit')}
                  aria-label={t('screens_general_edit')}
                  data-testid="screens-general-edit"
                  data-test-key={note.id}
                >
                  <Pencil />
                </button>
                <NoteDoneToggle
                  note={note}
                  onToggle={() => requests.patch(note.id, { done: !note.done })}
                />
                <button
                  type="button"
                  className="screen-note-delete"
                  onClick={() => setAskDelete(note)}
                  title={t('screens_delete_note')}
                  aria-label={t('screens_delete_note')}
                  data-testid="screens-general-delete"
                  data-test-key={note.id}
                >
                  <Trash />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        show={draft !== null}
        danger={false}
        title={
          draft?.id != null
            ? t('screens_general_edit')
            : t('screens_general_note')
        }
        message={
          <Form.Group controlId="screens-general-comment">
            <Form.Text className="d-block mb-2 mt-0">
              {t('screens_general_hint')}
            </Form.Text>
            <Form.Control
              as="textarea"
              rows={4}
              value={draft?.comment ?? ''}
              maxLength={5000}
              placeholder={t('screens_general_placeholder')}
              onChange={(event) =>
                draft && onDraft({ ...draft, comment: event.target.value })
              }
              required
              autoFocus
              data-testid="screens-general-comment"
            />
          </Form.Group>
        }
        confirmLabel={t('screens_save')}
        cancelLabel={t('screens_cancel')}
        onConfirm={save}
        onCancel={() => onDraft(null)}
        confirming={busy}
        confirmDisabled={!saveable}
        testId="screens-general-dialog"
      />
      <ConfirmDialog
        show={askDelete !== null}
        title={t('screens_delete_note')}
        message={t('screens_delete_general_confirm', {
          comment: askDelete?.comment || '-',
        })}
        confirmLabel={t('screens_delete_note')}
        cancelLabel={t('screens_cancel')}
        onConfirm={() => {
          if (askDelete) {
            requests.remove(askDelete.id);
          }
          setAskDelete(null);
        }}
        onCancel={() => setAskDelete(null)}
        testId="screens-general-delete-dialog"
      />
    </>
  );
};

export default GeneralNotes;
