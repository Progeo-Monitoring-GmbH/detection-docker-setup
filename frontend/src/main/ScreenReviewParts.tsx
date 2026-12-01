import { Badge } from 'react-bootstrap';
import {
  CheckCircle,
  CheckCircleFill,
  ExclamationTriangle,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { formatDate } from './dateFormat';
import { isOpenNote, type ScreenImage, type ScreenNote } from './screenReview';

/* Small parts shared by the screenshot review's cards, editor and general notes. */

/** "Done" on a note: marks it as dealt with, a second click reopens it. */
export const NoteDoneToggle = ({
  note,
  onToggle,
}: {
  note: ScreenNote;
  onToggle: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={`screen-note-done-toggle${note.done ? ' screen-note-done-toggle--done' : ''}`}
      onClick={onToggle}
      aria-pressed={Boolean(note.done)}
      title={note.done ? t('screens_note_reopen') : t('screens_note_mark_done')}
      data-testid="screen-note-done"
      data-test-key={note.id}
    >
      {note.done ? <CheckCircleFill /> : <CheckCircle />}
      <span>{t('screens_note_done')}</span>
    </button>
  );
};

/** Who marked a note as done, and when - nothing while it is open. */
export const NoteDoneMeta = ({ note }: { note: ScreenNote }) => {
  const { t } = useTranslation();
  if (!note.done) {
    return null;
  }
  return (
    <span className="d-block small screen-note-done-meta">
      {t('screens_note_done_by', {
        name: note.done_by_name ?? '–',
        date: note.done_at ? formatDate(note.done_at) : '–',
      })}
    </span>
  );
};

export const ImageBadges = ({
  image,
  notes,
}: {
  image: ScreenImage;
  notes: ScreenNote[];
}) => {
  const { t } = useTranslation();
  const open = notes.filter(isOpenNote).length;
  const done = notes.length - open;
  return (
    <span className="screen-badges">
      <Badge bg="primary">{t(`screens_device_${image.device}`)}</Badge>
      <Badge bg="secondary">{t(`screens_role_${image.role}`)}</Badge>
      <Badge bg="light" text="dark">
        {image.language.toUpperCase()}
      </Badge>
      {open > 0 && (
        <Badge bg="warning" text="dark">
          {t('screens_notes_count', { count: open })}
        </Badge>
      )}
      {done > 0 && (
        <Badge bg="success" data-testid="screen-notes-done-count">
          {t('screens_notes_done_count', { count: done })}
        </Badge>
      )}
      {image.errors.length > 0 && (
        <Badge bg="danger" title={image.errors.join('\n')}>
          <ExclamationTriangle className="me-1" />
          {t('screens_page_errors')}
        </Badge>
      )}
    </span>
  );
};
