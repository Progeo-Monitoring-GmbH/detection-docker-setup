import { type KeyboardEvent, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExclamationTriangle,
  Trash,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import { repeatedTestId } from '../../testIds';
import { formatDate } from '../dateFormat';
import { useNearViewport } from '../screenReviewHooks';
import {
  photoSender,
  photoSize,
  photoSubjects,
  type FlasherPhoto,
} from './flasherPhotos';
import { useFlasherPhotos, usePhotoSrc } from './useFlasherPhotos';
import './FlasherPhotosPanel.css';

const subjectsOf = (photo: FlasherPhoto, t: TFunction) =>
  photoSubjects(photo, { router: t('fp_router'), profile: t('fp_profile') });

/** The image of a photo - its thumbnail on a tile, the file in the modal. */
const PhotoImage = ({
  photo,
  thumb,
  enabled,
  alt,
}: {
  photo: FlasherPhoto;
  thumb: boolean;
  enabled: boolean;
  alt: string;
}) => {
  const { t } = useTranslation();
  const { src, failed } = usePhotoSrc(photo.id, thumb, enabled);
  if (failed) {
    return (
      <div className="fp-image-missing" data-testid="flasher-photo-failed">
        <ExclamationTriangle className="me-1" />
        {t('fp_image_failed')}
      </div>
    );
  }
  if (!src) {
    return (
      <div className="fp-image-missing">
        <Spinner size="sm" />
      </div>
    );
  }
  return <img src={src} alt={alt} data-testid="flasher-photo-img" />;
};

/** One tile: the thumbnail (loaded once near the window), the comment, what and when. */
const PhotoTile = ({
  photo,
  onOpen,
}: {
  photo: FlasherPhoto;
  onOpen: () => void;
}) => {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const near = useNearViewport(ref);
  const subjects = subjectsOf(photo, t);
  return (
    <button
      ref={ref}
      type="button"
      className="fp-tile"
      onClick={onOpen}
      {...repeatedTestId('flasher-photo-tile', photo.id)}
    >
      <div className="fp-thumb">
        <PhotoImage
          photo={photo}
          thumb
          enabled={near}
          alt={photo.caption || subjects.join(', ') || t('fp_photo')}
        />
      </div>
      <div className="fp-tile-body">
        {photo.caption ? (
          <div className="fp-caption" data-testid="flasher-photo-caption">
            {photo.caption}
          </div>
        ) : (
          <div className="fp-caption fp-muted">{t('fp_no_caption')}</div>
        )}
        {subjects.length > 0 && (
          <div className="fp-meta">{subjects.join(' · ')}</div>
        )}
        <div className="fp-meta fp-muted">
          {formatDate(photo.taken_at)}
          {photoSender(photo) && ` · ${photoSender(photo)}`}
        </div>
      </div>
    </button>
  );
};

const Detail = ({ label, value }: { label: string; value: string | null }) =>
  value ? (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  ) : null;

/** The photo large, its whole comment and every detail - with the neighbours a click (or arrow key) away. */
const PhotoModal = ({
  photos,
  index,
  onIndex,
  onHide,
  onDelete,
  deleting,
}: {
  photos: FlasherPhoto[];
  index: number;
  onIndex: (index: number) => void;
  onHide: () => void;
  onDelete: (photo: FlasherPhoto) => void;
  deleting: boolean;
}) => {
  const { t } = useTranslation();
  const photo = photos[index];
  // The photo whose "Löschen" was clicked - another photo asks again.
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const confirming = confirmId === photo.id;
  const { src } = usePhotoSrc(photo.id, false, true);
  const subjects = subjectsOf(photo, t);
  const previous = index > 0 ? () => onIndex(index - 1) : null;
  const next = index < photos.length - 1 ? () => onIndex(index + 1) : null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft' && previous) {
      previous();
    } else if (event.key === 'ArrowRight' && next) {
      next();
    }
  };
  const extension = photo.content_type === 'image/png' ? 'png' : 'jpg';
  return (
    <Modal
      show
      onHide={onHide}
      size="xl"
      centered
      onKeyDown={onKeyDown}
      data-testid="flasher-photo-modal"
    >
      <Modal.Header closeButton>
        <Modal.Title>
          {subjects.join(' · ') || t('fp_photo')}
          <span className="fp-position">
            {t('fp_position', { index: index + 1, count: photos.length })}
          </span>
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="fp-modal-body">
        <div className="fp-large">
          <PhotoImage
            photo={photo}
            thumb={false}
            enabled
            alt={photo.caption || t('fp_photo')}
          />
        </div>
        <div className="fp-details">
          <h6>{t('fp_comment')}</h6>
          <p
            className={photo.caption ? 'fp-comment' : 'fp-comment fp-muted'}
            data-testid="flasher-photo-comment"
          >
            {photo.caption || t('fp_no_caption')}
          </p>
          <dl>
            <Detail label={t('fp_router')} value={photo.serial} />
            <Detail label={t('fp_profile')} value={photo.profile_name} />
            <Detail label={t('fp_device_hash')} value={photo.device_hash} />
            <Detail
              label={t('fp_taken_at')}
              value={formatDate(photo.taken_at)}
            />
            <Detail
              label={t('fp_received_at')}
              value={formatDate(photo.received_at)}
            />
            <Detail label={t('fp_sender')} value={photoSender(photo)} />
            <Detail
              label={t('fp_file')}
              value={`${photo.width} × ${photo.height} px · ${photoSize(photo.size)}`}
            />
          </dl>
        </div>
      </Modal.Body>
      <Modal.Footer className="fp-modal-footer">
        <Button
          variant="outline-secondary"
          size="sm"
          disabled={!previous}
          onClick={() => previous?.()}
          data-testid="flasher-photo-previous"
        >
          <ChevronLeft className="me-1" />
          {t('fp_previous')}
        </Button>
        <Button
          variant="outline-secondary"
          size="sm"
          disabled={!next}
          onClick={() => next?.()}
          data-testid="flasher-photo-next"
        >
          {t('fp_next')}
          <ChevronRight className="ms-1" />
        </Button>
        <span className="flex-grow-1" />
        {src && (
          <a
            className="btn btn-outline-primary btn-sm"
            href={src}
            download={`${photo.id}.${extension}`}
            data-testid="flasher-photo-download"
          >
            <Download className="me-1" />
            {t('fp_download')}
          </a>
        )}
        {confirming ? (
          <span
            className="fp-delete-confirm"
            data-testid="flasher-photo-delete-confirm"
          >
            <strong>{t('fp_delete_confirm')}</strong>
            <Button
              variant="outline-secondary"
              size="sm"
              disabled={deleting}
              onClick={() => setConfirmId(null)}
              data-testid="flasher-photo-delete-cancel"
            >
              {t('fp_delete_cancel')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={deleting}
              onClick={() => onDelete(photo)}
              data-testid="flasher-photo-delete-yes"
            >
              {deleting && <Spinner size="sm" className="me-1" />}
              {t('fp_delete_yes')}
            </Button>
          </span>
        ) : (
          <Button
            variant="outline-danger"
            size="sm"
            onClick={() => setConfirmId(photo.id)}
            data-testid="flasher-photo-delete"
          >
            <Trash className="me-1" />
            {t('fp_delete')}
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

/**
 * Tab "Fotos" of /staff/flasher/: the photos the installers took in the LUA
 * Flasher app, newest first, each with its comment - searchable (comment,
 * router, profile, sender), a page at a time. A click shows it large.
 */
const FlasherPhotosPanel = () => {
  const { t } = useTranslation();
  const {
    search,
    setSearch,
    query,
    photos,
    total,
    loading,
    more,
    remove,
    deleting,
  } = useFlasherPhotos();
  const [open, setOpen] = useState<number | null>(null);

  // Deleted: the modal shows the next photo (the previous at the end), none left - it closes.
  const onDelete = (photo: FlasherPhoto) =>
    remove(photo.id, () =>
      setOpen((current) => {
        const left = (photos?.length ?? 1) - 1;
        return current === null || left === 0
          ? null
          : Math.min(current, left - 1);
      }),
    );

  return (
    <PanelCard
      title={t('fp_title')}
      testId="flasher-photos-panel"
      foldable={false}
      actions={
        <Form.Control
          size="sm"
          type="search"
          className="fp-search"
          placeholder={t('fp_search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          data-testid="flasher-photos-search"
        />
      }
    >
      {photos === null ? (
        <Spinner size="sm" />
      ) : photos.length === 0 ? (
        <div className="fp-empty" data-testid="flasher-photos-empty">
          {query ? t('fp_no_matches') : t('fp_none')}
        </div>
      ) : (
        <>
          <div className="fp-count" data-testid="flasher-photos-count">
            {t('fp_count', { shown: photos.length, total })}
          </div>
          <div className="fp-grid">
            {photos.map((photo, index) => (
              <PhotoTile
                key={photo.id}
                photo={photo}
                onOpen={() => setOpen(index)}
              />
            ))}
          </div>
          {photos.length < total && (
            <div className="fp-more">
              <Button
                variant="outline-secondary"
                size="sm"
                disabled={loading}
                onClick={more}
                data-testid="flasher-photos-more"
              >
                {loading && <Spinner size="sm" className="me-2" />}
                {t('fp_more', { count: total - photos.length })}
              </Button>
            </div>
          )}
        </>
      )}
      {open !== null && photos?.[open] && (
        <PhotoModal
          photos={photos}
          index={open}
          onIndex={setOpen}
          onHide={() => setOpen(null)}
          onDelete={onDelete}
          deleting={deleting === photos[open].id}
        />
      )}
    </PanelCard>
  );
};

export default FlasherPhotosPanel;
