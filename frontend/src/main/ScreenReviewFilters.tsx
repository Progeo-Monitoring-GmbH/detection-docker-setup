import { Form, Spinner } from 'react-bootstrap';
import { ChatLeftText, Download, Trash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../components/ui/kit/PillButton';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import KeyHints from '../components/ui/KeyHints';
import { formatDate } from './dateFormat';
import StagingFetchButton from './StagingFetchButton';
import type {
  ScreenDevice,
  ScreenFilter,
  ScreenLanguage,
  ScreenRole,
  ScreenRun,
} from './screenReview';

/* The toolbar, the filter bar and the key hints of the screenshot review (ScreenReviewView.tsx). */

type ToolbarProps = {
  /** The loaded run, null while none is. */
  detail: { notes: unknown[] } | null;
  runId: string | null;
  isSuperuser: boolean;
  exporting: boolean;
  onFetched: () => void;
  onGeneralNote: () => void;
  onExport: () => void;
  onDeleteRun: () => void;
};

export const ScreenReviewToolbar = ({
  detail,
  runId,
  isSuperuser,
  exporting,
  onFetched,
  onGeneralNote,
  onExport,
  onDeleteRun,
}: ToolbarProps) => {
  const { t } = useTranslation();
  const noteCount = detail?.notes.length ?? 0;
  return (
    <div className="d-flex gap-2 flex-wrap">
      {/* No screenshot container here (live): the runs come from staging. */}
      <StagingFetchButton onFetched={onFetched} />
      {detail && (
        <PillButton
          label={t('screens_general_note')}
          title={t('screens_general_hint')}
          icon={<ChatLeftText />}
          onClick={onGeneralNote}
          testId="screens-general-note"
        />
      )}
      {runId && (
        <PillButton
          label={t('screens_export', { count: noteCount })}
          icon={
            exporting ? <Spinner animation="border" size="sm" /> : <Download />
          }
          onClick={onExport}
          disabled={exporting || noteCount === 0}
          testId="screens-export"
        />
      )}
      {runId && isSuperuser && (
        <PillButton
          label={t('screens_delete_run')}
          icon={<Trash />}
          onClick={onDeleteRun}
          testId="screens-delete-run"
        />
      )}
    </div>
  );
};

type FiltersProps = {
  runs: ScreenRun[];
  runId: string | null;
  onRun: (run: string) => void;
  filter: ScreenFilter;
  onFilter: (part: Partial<ScreenFilter>) => void;
  shownCount: number;
  reviewedCount: number;
  total: number;
};

/** The run, the filters and how many screenshots they show / are reviewed. */
export const ScreenReviewFilters = ({
  runs,
  runId,
  onRun,
  filter,
  onFilter,
  shownCount,
  reviewedCount,
  total,
}: FiltersProps) => {
  const { t } = useTranslation();
  return (
    <div className="screen-review-filters">
      <Form.Select
        size="sm"
        className="screen-review-run"
        value={runId ?? ''}
        onChange={(event) => onRun(event.target.value)}
        aria-label={t('screens_run')}
        data-testid="screens-run"
      >
        {runs.map((run) => (
          <option key={run.run} value={run.run}>
            {formatDate(run.created)} ·{' '}
            {t('screens_count', { count: run.images })} ·{' '}
            {t('screens_notes_count', { count: run.notes })}
          </option>
        ))}
      </Form.Select>
      <SegmentedControl
        testId="screens-device"
        options={[
          { value: 'all', label: t('screens_device_all') },
          { value: 'pc', label: t('screens_device_pc') },
          { value: 'mobile', label: t('screens_device_mobile') },
          { value: 'tablet', label: t('screens_device_tablet') },
          { value: 'tabletwide', label: t('screens_device_tabletwide') },
        ]}
        value={filter.device}
        onChange={(value) => onFilter({ device: value as ScreenDevice | 'all' })}
      />
      <SegmentedControl
        testId="screens-role"
        options={[
          { value: 'all', label: t('screens_role_all') },
          { value: 'user', label: t('screens_role_user') },
          { value: 'staff', label: t('screens_role_staff') },
        ]}
        value={filter.role}
        onChange={(value) => onFilter({ role: value as ScreenRole | 'all' })}
      />
      <SegmentedControl
        testId="screens-language"
        options={[
          { value: 'all', label: t('screens_language_all') },
          { value: 'de', label: 'DE' },
          { value: 'en', label: 'EN' },
          { value: 'nl', label: 'NL' },
        ]}
        value={filter.language}
        onChange={(value) =>
          onFilter({ language: value as ScreenLanguage | 'all' })
        }
      />
      <SegmentedControl
        testId="screens-kind"
        options={[
          { value: 'all', label: t('screens_kind_all') },
          { value: 'page', label: t('screens_kind_page') },
          { value: 'dialog', label: t('screens_kind_dialog') },
        ]}
        value={filter.kind}
        onChange={(value) => onFilter({ kind: value as ScreenFilter['kind'] })}
      />
      <Form.Check
        type="switch"
        id="screens-commented-only"
        label={t('screens_commented_only')}
        checked={filter.commentedOnly}
        onChange={(event) => onFilter({ commentedOnly: event.target.checked })}
        data-testid="screens-commented-only"
      />
      <Form.Check
        type="switch"
        id="screens-hide-reviewed"
        label={t('screens_hide_reviewed')}
        checked={filter.hideReviewed}
        onChange={(event) => onFilter({ hideReviewed: event.target.checked })}
        data-testid="screens-hide-reviewed"
      />
      <span className="small text-muted" data-testid="screens-count">
        {t('screens_count', { count: shownCount })} ·{' '}
        {t('screens_reviewed_count', {
          count: reviewedCount,
          total,
        })}
      </span>
    </div>
  );
};

/** How to move through the gallery: swipes on touch screens, else the keys. */
export const GalleryHints = ({ touch }: { touch: boolean }) => {
  const { t } = useTranslation();
  return (
    <div className="screen-review-hints" data-testid="screens-hints">
      {touch ? (
        <span className="small text-muted">{t('screens_swipe_hint')}</span>
      ) : (
        <KeyHints
          title={t('screens_keys_title')}
          hints={[
            {
              id: 'screens-part',
              keys: ['←/→'],
              label: t('screens_key_parts'),
            },
            {
              id: 'screens-screen',
              keys: ['↑/↓'],
              label: t('screens_key_screens'),
            },
            {
              id: 'screens-reviewed',
              keys: ['R'],
              label: t('screens_key_reviewed'),
            },
            { keys: ['Enter'], label: t('screens_key_open') },
          ]}
        />
      )}
    </div>
  );
};
