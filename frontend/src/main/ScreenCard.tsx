import { ChatLeftText, CheckCircle, CheckCircleFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../components/ui/kit/PillButton';
import { formatDate } from './dateFormat';
import StitchedScreenshot from './StitchedScreenshot';
import ScreenLocation from './ScreenLocation';
import { ImageBadges } from './ScreenReviewParts';
import { useScreenshotSrc } from './screenReviewHooks';
import type { ReviewedMark, ScreenImage, ScreenNote } from './screenReview';

/** Part height of the gallery's previews (px on screen). */
const PREVIEW_PART_HEIGHT = 300;
/**
 * A screenshot of the gallery: its name, badges and parts - the part the
 * cursor is on framed (`activePart`, only on the active card).
 */
const ScreenCard = ({
  run,
  image,
  notes,
  cache,
  activePart,
  reviewed,
  onOpen,
  onSelectPart,
  onToggleReviewed,
}: {
  run: string;
  image: ScreenImage;
  notes: ScreenNote[];
  cache: Map<string, string>;
  activePart: number | null;
  reviewed: ReviewedMark | null;
  onOpen: () => void;
  onSelectPart: (part: number) => void;
  onToggleReviewed: () => void;
}) => {
  const { t } = useTranslation();
  // Every screenshot of the filter loads right away - moving on is instant.
  const src = useScreenshotSrc(cache, run, image.file, true);
  return (
    <div
      className={`screen-card${activePart != null ? ' screen-card--active' : ''}${reviewed ? ' screen-card--reviewed' : ''}`}
      data-testid="screen-card"
      data-test-key={image.file}
    >
      <div className="screen-card-head">
        <button
          type="button"
          className="screen-card-title"
          onClick={onOpen}
          data-testid="screen-card-open"
        >
          {image.action}
        </button>
        <ScreenLocation image={image} />
        <ImageBadges image={image} notes={notes} />
        <PillButton
          label={reviewed ? t('screens_reviewed') : t('screens_mark_reviewed')}
          title={
            reviewed
              ? t('screens_reviewed_by', {
                  name: reviewed.reviewed_by_name ?? '–',
                  date: formatDate(reviewed.created),
                })
              : t('screens_mark_reviewed_hint')
          }
          onClick={onToggleReviewed}
          active={Boolean(reviewed)}
          icon={reviewed ? <CheckCircleFill /> : <CheckCircle />}
          testId="screen-card-reviewed"
          testKey={image.file}
        />
        <PillButton
          label={t('screens_comment')}
          onClick={onOpen}
          icon={<ChatLeftText />}
          testId="screen-card-comment"
          testKey={image.file}
        />
      </div>
      {/* A click on a part puts the cursor there; a double click opens the screenshot for comments. */}
      <div
        className="screen-card-parts"
        onClick={(event) => {
          const part = (event.target as Element).closest<HTMLElement>(
            '[data-part-index]',
          );
          if (part) {
            onSelectPart(Number(part.dataset.partIndex));
          }
        }}
        onDoubleClick={onOpen}
        role="presentation"
      >
        <StitchedScreenshot
          src={src}
          image={image}
          partHeight={PREVIEW_PART_HEIGHT}
          notes={notes}
          activePart={activePart}
          testId="screen-card-parts"
        />
      </div>
    </div>
  );
};

export default ScreenCard;
