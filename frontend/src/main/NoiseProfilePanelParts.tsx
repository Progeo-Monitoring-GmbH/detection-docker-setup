import { Button, Spinner } from 'react-bootstrap';
import { XLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import PillSelect from '../components/ui/kit/PillSelect';
import { formatDate, formatDuration } from './dateFormat';
import {
  type NoiseProfile,
  type NoiseRating,
  type RatingLevel,
  ratingLevel,
  type RatingMeasure,
} from './noiseProfiles';

/** What the measurements of the Analyse tab show (staff). */
export type NoiseViewState = 'active' | 'test' | 'draft' | 'raw' | 'none';

/** The time span (ms) a new profile is made from. */
export type ProfileRange = { from: number; to: number };

/** The panel's buttons: as high as its pill select (32 px), text centred. */
const BUTTON_CLASS = 'd-inline-flex align-items-center noise-profile-btn';

/** The quick spans next to "Neu aus Zeitraum" (days up to now). */
const QUICK_RANGE_DAYS = [7, 30] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether `range` is the quick span of `days` (it ends about now: within a minute of its length). */
const isQuickRange = (range: ProfileRange | null, days: number) =>
  range != null && Math.abs(range.to - range.from - days * DAY_MS) < 60_000;

/** The traffic light's colours: text, background, border. */
const LEVEL_COLORS: Record<RatingLevel, { text: string; background: string; border: string }> = {
  good: { text: '#1e7b34', background: 'rgba(141, 193, 96, 0.2)', border: '#8dc160' },
  fair: { text: '#8a5a00', background: 'rgba(251, 188, 21, 0.2)', border: '#fbbc15' },
  poor: { text: '#b42318', background: 'rgba(220, 38, 38, 0.1)', border: 'rgba(220, 38, 38, 0.55)' },
};

/** A tile without a rating: the neutral surface. */
const NO_LEVEL_COLORS = {
  text: 'var(--progeo-warm-gray-4)',
  background: 'var(--progeo-surface)',
  border: 'var(--progeo-warm-gray-2)',
  dot: 'var(--progeo-warm-gray-3)',
};

const percent = (value: number) => `${Math.round(value * 100)} %`;

/** One big measure of a rating, in its traffic-light colour. */
const RatingTile = ({
  label,
  measure,
  value,
  text,
  hint,
}: {
  label: string;
  measure: RatingMeasure;
  value: number | null;
  text: string;
  hint: string;
}) => {
  const level = value == null ? null : ratingLevel(measure, value);
  const colors = level
    ? { ...LEVEL_COLORS[level], dot: LEVEL_COLORS[level].border }
    : NO_LEVEL_COLORS;
  return (
    <div
      data-testid={`noise-rating-${measure}`}
      data-level={level ?? 'none'}
      title={hint}
      className="rounded-3 px-3 py-2 noise-rating-card"
      style={{
        background: colors.background,
        border: `2px solid ${colors.border}`,
      }}
    >
      <div className="d-flex align-items-center gap-2 small fw-semibold text-uppercase noise-rating-card-label">
        <span
          aria-hidden="true"
          className="noise-rating-card-dot"
          style={{ background: colors.dot }}
        />
        {label}
      </div>
      <div
        className="fw-bold noise-rating-card-value"
        data-testid={`noise-rating-${measure}-value`}
        style={{ color: colors.text }}
      >
        {text}
      </div>
    </div>
  );
};

/** The three measures of a rating: label and hint keys, and the value's text. */
const RATING_MEASURES: {
  measure: RatingMeasure;
  label: string;
  hint: string;
  text: (rating: NoiseRating) => string;
}[] = [
  {
    measure: 'score',
    label: 'noise_profile_score',
    hint: 'noise_profile_score_hint',
    text: (rating) => `${rating.score} %`,
  },
  {
    measure: 'fit',
    label: 'noise_profile_fit',
    hint: 'noise_profile_fit_hint',
    text: (rating) => percent(rating.fit),
  },
  {
    measure: 'effect',
    label: 'noise_profile_effect',
    hint: 'noise_profile_effect_hint',
    text: (rating) => percent(rating.effect),
  },
];

/** Bewertung, Passung and Wirkung of a rating - big, as traffic lights. */
export const NoiseRatingTiles = ({ rating }: { rating: NoiseRating | null }) => {
  const { t } = useTranslation();
  return (
    <div>
      <div className="d-flex flex-wrap gap-3">
        {RATING_MEASURES.map(({ measure, label, hint, text }) => (
          <RatingTile
            key={measure}
            label={t(label)}
            measure={measure}
            value={rating ? rating[measure] : null}
            text={rating ? text(rating) : '–'}
            hint={t(hint)}
          />
        ))}
      </div>
      {rating && (
        <div className="small text-muted mt-1" title={t('noise_profile_rating_hint')} data-testid="noise-rating-details">
          {t('noise_profile_rating_details', {
            before: rating.exceedBefore,
            after: rating.exceedAfter,
            count: rating.measurements,
          })}
        </div>
      )}
    </div>
  );
};

/** What the measurements show right now - the status in the panel head. */
export const noiseViewLabel = (
  view: NoiseViewState,
  active: NoiseProfile | null,
  tested: NoiseProfile | null,
  t: TFunction,
) =>
  ({
    active: active ? t('noise_profile_view_active', { name: active.name }) : t('noise_profile_view_none'),
    none: t('noise_profile_view_none'),
    raw: t('noise_profile_view_raw'),
    test: t('noise_profile_view_test', { name: tested?.name ?? '' }),
    draft: t('noise_profile_view_draft'),
  })[view];

/** Folded: the rating's score as a coloured pill. */
const FoldedScore = ({ score }: { score: number }) => {
  const { t } = useTranslation();
  const colors = LEVEL_COLORS[ratingLevel('score', score)];
  return (
    <span
      className="rounded-pill px-2 fw-semibold small"
      data-testid="noise-profile-folded-score"
      style={{
        color: colors.text,
        background: colors.background,
        border: `1px solid ${colors.border}`,
      }}
    >
      {t('noise_profile_score')} {score} %
    </span>
  );
};

/** The panel head: the fold toggle, the device, (folded) the score, what is shown. */
export const NoiseProfileHeader = ({
  open,
  onToggle,
  deviceName,
  rating,
  viewLabel,
  busy,
}: {
  open: boolean;
  onToggle: () => void;
  deviceName: string | null;
  rating: NoiseRating | null;
  viewLabel: string;
  busy: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <Button
        variant="link"
        className="p-0 text-decoration-none fw-semibold noise-profile-toggle"
        aria-expanded={open}
        aria-controls="analyse-noise-profile"
        onClick={onToggle}
        data-testid="noise-profile-toggle"
      >
        <span className="me-2">{open ? '▾' : '▸'}</span>
        {t('noise_profile_label')}
      </Button>
      {deviceName && (
        <span className="small text-muted" data-testid="noise-profile-device">
          {deviceName}
        </span>
      )}
      {/* Folded: the rating and what is shown, in one line. */}
      {!open && rating && <FoldedScore score={rating.score} />}
      <small className="text-muted ms-auto" data-testid="noise-profile-status">
        {viewLabel}
      </small>
      {busy && <Spinner size="sm" animation="border" className="text-muted" data-testid="noise-profile-busy" />}
    </>
  );
};

type ProfileButtonsProps = {
  selected: NoiseProfile;
  /** Busy or editing: only the download stays. */
  locked: boolean;
};

/** Try the picked profile out (or end that) - and switch it active for everyone. */
const ProfileUseButtons = ({
  selected,
  tried,
  locked,
  onTest,
  onActivate,
}: ProfileButtonsProps & {
  /** It is the profile tried out right now. */
  tried: boolean;
  onTest: (id: number | null) => void;
  onActivate: (profile: NoiseProfile) => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <Button
        size="sm"
        variant={tried ? 'primary' : 'outline-primary'}
        aria-pressed={tried}
        className={BUTTON_CLASS}
        title={t('noise_profile_apply_hint')}
        disabled={locked}
        onClick={() => onTest(tried ? null : selected.id)}
        data-testid="noise-profile-apply"
      >
        {tried ? t('noise_profile_apply_end') : t('noise_profile_apply')}
      </Button>
      {!selected.is_active && (
        <Button
          size="sm"
          variant="outline-success"
          className={BUTTON_CLASS}
          title={t('noise_profile_activate_hint')}
          disabled={locked}
          onClick={() => onActivate(selected)}
          data-testid="noise-profile-activate"
        >
          {t('noise_profile_activate')}
        </Button>
      )}
    </>
  );
};

/** Edit, download (as CSV) and delete the picked profile. */
const ProfileFileButtons = ({
  selected,
  locked,
  onEdit,
  onDownload,
  onDelete,
}: ProfileButtonsProps & {
  onEdit: (profile: NoiseProfile) => void;
  onDownload: (profile: NoiseProfile) => void;
  onDelete: (profile: NoiseProfile) => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <Button
        size="sm"
        variant="outline-secondary"
        className={BUTTON_CLASS}
        disabled={locked}
        onClick={() => onEdit(selected)}
        data-testid="noise-profile-edit"
      >
        {t('noise_profile_edit')}
      </Button>
      <Button
        size="sm"
        variant="outline-secondary"
        className={BUTTON_CLASS}
        title={t('noise_profile_csv_hint')}
        onClick={() => onDownload(selected)}
        data-testid="noise-profile-download"
      >
        {t('noise_profile_csv')}
      </Button>
      <Button
        size="sm"
        variant="outline-danger"
        className={BUTTON_CLASS}
        disabled={locked}
        data-testid="noise-profile-delete"
        onClick={() => onDelete(selected)}
      >
        {t('noise_profile_delete')}
      </Button>
    </>
  );
};

/** A profile in the select: its name, score and (when it is) the active badge. */
const optionLabel = (
  profile: NoiseProfile,
  ratings: ReadonlyMap<number, NoiseRating | null>,
  t: TFunction,
) => {
  const score = ratings.get(profile.id)?.score;
  return [
    profile.name,
    score != null ? `${score} %` : null,
    profile.is_active ? t('noise_profile_active_badge') : null,
  ]
    .filter(Boolean)
    .join(' · ');
};

type ControlsProps = {
  profiles: NoiseProfile[];
  ratings: ReadonlyMap<number, NoiseRating | null>;
  selected: NoiseProfile | null;
  active: NoiseProfile | null;
  testedId: number | null;
  /** Busy or editing. */
  locked: boolean;
  onSelect: (id: number | null) => void;
  onTest: (id: number | null) => void;
  onActivate: (profile: NoiseProfile) => void;
  onDeactivate: () => void;
  onEdit: (profile: NoiseProfile) => void;
  onDownload: (profile: NoiseProfile) => void;
  onDelete: (profile: NoiseProfile) => void;
};

/** Switches the active profile off - for everyone. */
const DeactivateButton = ({
  active,
  locked,
  onDeactivate,
}: {
  active: NoiseProfile;
  locked: boolean;
  onDeactivate: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Button
      size="sm"
      variant="outline-warning"
      className={BUTTON_CLASS}
      title={t('noise_profile_deactivate_hint', { name: active.name })}
      disabled={locked}
      onClick={onDeactivate}
      data-testid="noise-profile-deactivate"
    >
      {t('noise_profile_deactivate')}
    </Button>
  );
};

/** Pick, try, switch active, edit, download, delete. */
export const NoiseProfileControls = ({
  profiles,
  ratings,
  selected,
  active,
  testedId,
  locked,
  onSelect,
  ...buttons
}: ControlsProps) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap align-items-center gap-2" data-testid="noise-profile-controls">
      <PillSelect
        testId="noise-profile-select"
        label={t('noise_profile_label')}
        title={t('noise_profile_hint')}
        options={[
          { value: '', label: profiles.length ? t('noise_profile_choose') : t('noise_profile_empty') },
          ...profiles.map((profile) => ({ value: String(profile.id), label: optionLabel(profile, ratings, t) })),
        ]}
        value={selected ? String(selected.id) : ''}
        onChange={(value) => onSelect(value ? Number(value) : null)}
      />
      {selected && (
        <>
          <ProfileUseButtons selected={selected} tried={testedId === selected.id} locked={locked} {...buttons} />
          <ProfileFileButtons selected={selected} locked={locked} {...buttons} />
        </>
      )}
      {active && <DeactivateButton active={active} locked={locked} onDeactivate={buttons.onDeactivate} />}
    </div>
  );
};

/** The selected span: from - to, its length and the cross that clears it. */
const RangeSpan = ({ range, onClear }: { range: ProfileRange; onClear: () => void }) => {
  const { t } = useTranslation();
  return (
    <>
      <span className="fw-semibold">{t('noise_profile_range')}</span>
      <span className="noise-profile-tabular" data-testid="noise-profile-range-span">
        {formatDate(range.from, 'dateTime')} – {formatDate(range.to, 'dateTime')}
      </span>
      <span
        className="rounded-pill px-2 fw-semibold noise-profile-range-length"
        data-testid="noise-profile-range-length"
      >
        {formatDuration(range.to - range.from)}
      </span>
      <button
        type="button"
        className="btn btn-link p-0 text-muted lh-1"
        title={t('noise_profile_range_clear')}
        aria-label={t('noise_profile_range_clear')}
        onClick={onClear}
        data-testid="noise-profile-range-clear"
      >
        <XLg size={11} />
      </button>
    </>
  );
};

/** The quick spans ("Letzte 7 Tage"): the last days up to now - pressed while picked. */
const QuickRangeButtons = ({
  range,
  locked,
  onPickRange,
}: {
  range: ProfileRange | null;
  locked: boolean;
  onPickRange: (range: ProfileRange) => void;
}) => {
  const { t } = useTranslation();
  return QUICK_RANGE_DAYS.map((days) => {
    const picked = isQuickRange(range, days);
    return (
      <Button
        key={days}
        size="sm"
        variant={picked ? 'primary' : 'outline-primary'}
        aria-pressed={picked}
        className={BUTTON_CLASS}
        title={t('noise_profile_range_last_days_hint', { count: days })}
        disabled={locked}
        data-testid={`noise-profile-range-last-${days}`}
        onClick={() => {
          const to = Date.now();
          onPickRange({ from: to - days * DAY_MS, to });
        }}
      >
        {t('noise_profile_range_last_days', { count: days })}
      </Button>
    );
  });
};

/** The span a new profile is made from - and how long it is. */
export const NoiseProfileRangeBar = ({
  range,
  locked,
  onClearRange,
  onPickRange,
  onCreate,
}: {
  range: ProfileRange | null;
  /** Busy or editing. */
  locked: boolean;
  onClearRange: () => void;
  onPickRange: (range: ProfileRange) => void;
  onCreate: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="d-flex flex-wrap align-items-center gap-2 small noise-profile-surface"
      data-testid="noise-profile-range"
    >
      {range ? (
        <RangeSpan range={range} onClear={onClearRange} />
      ) : (
        <span className="text-muted" data-testid="noise-profile-range-none">
          {t('noise_profile_range_none')}
        </span>
      )}
      <div className="d-flex flex-wrap gap-2 ms-auto">
        <QuickRangeButtons range={range} locked={locked} onPickRange={onPickRange} />
        <Button
          size="sm"
          variant="primary"
          className={BUTTON_CLASS}
          title={t('noise_profile_new_hint')}
          disabled={locked || !range}
          onClick={onCreate}
          data-testid="noise-profile-new"
        >
          {t('noise_profile_new')}
        </Button>
      </div>
    </div>
  );
};
