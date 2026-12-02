import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Spinner } from 'react-bootstrap';
import { ChevronDown, ChevronUp } from 'react-bootstrap-icons';
import PillButton from '../components/ui/kit/PillButton';
import type { SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { formatDate } from './dateFormat';
import {
  EVENT_RATED,
  REGION_MARKED,
  categoryCount,
  dailyGain,
  fixCount,
  formatPoints,
  formatScore,
  scoreboardDays,
  type QaUser,
  type Scoreboard,
} from './qaScoreboardData';

export type RankedUser = QaUser & {
  rank: number;
  last: string | null;
  daily: number;
  fixes: number;
  rated: number;
  marked: number;
};

type Column = SearchableColumn<RankedUser>;

/** The table rows: the users in the board's order with their counts. */
export const rankUsers = (board: Scoreboard): RankedUser[] => {
  const days = scoreboardDays(board);
  return board.users.map((user, index) => ({
    ...user,
    rank: index + 1,
    daily: dailyGain(user, days),
    fixes: fixCount(user),
    rated: categoryCount(user, EVENT_RATED),
    marked: categoryCount(user, REGION_MARKED),
    last: user.awards.length ? user.awards[user.awards.length - 1].at : null,
  }));
};

/** The KPI tiles above the chart: mean score, its change, points earned and unattributed. */
export const scoreboardKpis = (board: Scoreboard, t: TFunction) => {
  const first = board.mean[0];
  const today = board.mean[board.mean.length - 1];
  const earned = board.users.reduce((sum, user) => sum + user.total, 0);
  const fixes = board.users.reduce((sum, user) => sum + fixCount(user), 0);
  const change = first && today ? today.score - first.score : null;
  return [
    {
      label: t('qa_kpi_mean'),
      value: today ? formatScore(today.score) : '–',
      unit: '/ 100',
      note: today
        ? t('qa_mean_locations', { count: today.locations })
        : undefined,
      testId: 'qa-kpi-mean',
    },
    {
      label: t('qa_kpi_change'),
      value: change === null ? '–' : formatScore(change, true),
      note: first
        ? t('qa_kpi_since', {
            date: formatDate(`${first.day}T12:00:00`, 'date'),
          })
        : undefined,
      testId: 'qa-kpi-change',
    },
    {
      label: t('qa_kpi_earned'),
      value: formatPoints(earned),
      note: t('qa_kpi_fixes', { count: fixes }),
      testId: 'qa-kpi-earned',
    },
    {
      label: t('qa_kpi_unattributed'),
      value: formatPoints(board.unattributed.total),
      note: t('qa_kpi_fixes', { count: board.unattributed.count }),
      testId: 'qa-kpi-unattributed',
    },
  ];
};

const userColumn = (t: TFunction, colors: Map<number, string>): Column => ({
  id: 'user',
  name: t('qa_column_user'),
  sortable: true,
  selector: (row) => row.username.toLowerCase(),
  cell: (row) => (
    <span className="qa-scoreboard-user">
      {/* The line's colour beside the name - the name carries the identity. */}
      <span
        className="qa-scoreboard-swatch"
        style={{ backgroundColor: colors.get(row.id) ?? 'transparent' }}
        aria-hidden="true"
      />
      {row.username}
    </span>
  ),
  searchText: (row) => row.username,
});

/** A right-aligned, sortable number column. */
const countColumn = (
  id: string,
  name: Column['name'],
  selector: (row: RankedUser) => number,
  cell?: Column['cell'],
): Column => ({ id, name, right: true, sortable: true, selector, ...(cell ? { cell } : {}) });

/** The ranking table's columns; `colors` are the chart's line colours per user id. */
export const useScoreboardColumns = (colors: Map<number, string>) => {
  const { t } = useTranslation();
  return useMemo<Column[]>(
    () => [
      {
        id: 'rank',
        name: '#',
        width: '56px',
        sortable: true,
        selector: (row) => row.rank,
      },
      userColumn(t, colors),
      countColumn('points', t('qa_column_points'), (row) => row.total, (row) => <strong>{formatPoints(row.total)}</strong>),
      // "⌀ Tageszuwachs": the points per day since the scoreboard starts.
      countColumn(
        'daily',
        <span title={t('qa_column_daily_hint')}>{t('qa_column_daily')}</span>,
        (row) => row.daily,
        (row) => formatPoints(row.daily),
      ),
      countColumn('fixes', t('qa_column_fixes'), (row) => row.fixes),
      // Measure events: 1 point each (backend readiness_qa).
      countColumn('rated', t('readiness_check_event_rated'), (row) => row.rated),
      countColumn('marked', t('readiness_check_region_marked'), (row) => row.marked),
      {
        id: 'last',
        name: t('qa_column_last'),
        sortable: true,
        selector: (row) => row.last ?? '',
        cell: (row) => (row.last ? formatDate(row.last) : '–'),
      },
    ],
    [colors, t],
  );
};

/** Load / reload and the minimize toggle in the panel header. */
export const ScoreboardActions = ({
  collapsed,
  loaded,
  loading,
  onLoad,
  onToggle,
}: {
  collapsed: boolean;
  loaded: boolean;
  loading: boolean;
  onLoad: () => void;
  onToggle: () => void;
}) => {
  const { t } = useTranslation();
  const toggleLabel = collapsed
    ? t('qa_scoreboard_expand')
    : t('qa_scoreboard_collapse');
  return (
    <div className="qa-scoreboard-actions">
      {!collapsed && (
        <PillButton
          label={
            loaded ? t('qa_scoreboard_reload') : t('qa_scoreboard_load')
          }
          onClick={onLoad}
          disabled={loading}
          icon={
            loading ? <Spinner animation="border" size="sm" /> : undefined
          }
          testId="qa-scoreboard-load"
        />
      )}
      <button
        type="button"
        className="qa-scoreboard-toggle"
        onClick={onToggle}
        aria-expanded={!collapsed}
        title={toggleLabel}
        aria-label={toggleLabel}
        data-testid="qa-scoreboard-toggle"
      >
        {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
    </div>
  );
};
