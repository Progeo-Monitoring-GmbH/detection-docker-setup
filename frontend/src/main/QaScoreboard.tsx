import { lazy, Suspense, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import { Trophy } from 'react-bootstrap-icons';
import KpiStrip from '../components/ui/kit/KpiStrip';
import PanelCard from '../components/ui/kit/PanelCard';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import { userColors, type Scoreboard } from './qaScoreboardData';
import {
  rankUsers,
  scoreboardKpis,
  ScoreboardActions,
  useScoreboardColumns,
  type RankedUser,
} from './QaScoreboardParts';
import { useScoreboard, useScoreboardCollapsed } from './useQaScoreboard';
import './QaScoreboard.css';

// Plotly only once the scoreboard is loaded - not with the checklist.
const QaScoreboardChart = lazy(() => import('./QaScoreboardChart'));

/** The loaded board: KPIs, the charts and the ranking. */
const ScoreboardBody = ({
  board,
  colors,
}: {
  board: Scoreboard;
  colors: Map<number, string>;
}) => {
  const { t } = useTranslation();
  const ranked = useMemo(() => rankUsers(board), [board]);
  const columns = useScoreboardColumns(colors);
  const kpis = useMemo(() => scoreboardKpis(board, t), [board, t]);
  return (
    <>
      <KpiStrip tiles={kpis} testId="qa-scoreboard-kpis" />
      <Suspense
        fallback={
          <div className="qa-scoreboard-plot-loading">
            <Spinner animation="border" size="sm" />
          </div>
        }
      >
        <QaScoreboardChart board={board} colors={colors} />
      </Suspense>
      {board.users.every((user) => user.count === 0) && (
        <div className="small text-muted" data-testid="qa-scoreboard-empty">
          {t('qa_scoreboard_empty')}
        </div>
      )}
      <SearchableDataTable<RankedUser>
        columns={columns}
        data={ranked}
        dense
        testId="qa-scoreboard-table"
        mobileColumns={['rank', 'user', 'points']}
      />
    </>
  );
};

/**
 * The readiness scoreboard (checklist overview): the mean score of all
 * locations over time and each staff member's points for the checks they
 * fixed - loaded on demand ("Load scoreboard").
 */
const QaScoreboard = () => {
  const { t } = useTranslation();
  const { board, loading, load } = useScoreboard();
  const { collapsed, toggleCollapsed } = useScoreboardCollapsed();

  const colors = useMemo(() => userColors(board?.users ?? []), [board]);

  return (
    <PanelCard
      // Minimizes itself (collapsed).
      foldable={false}
      title={
        <span className="qa-scoreboard-title">
          <Trophy aria-hidden="true" /> {t('qa_scoreboard_title')}
        </span>
      }
      actions={
        <ScoreboardActions
          collapsed={collapsed}
          loaded={board !== null}
          loading={loading}
          onLoad={() => load()}
          onToggle={toggleCollapsed}
        />
      }
      // Minimized: the header only (the body stays mounted, a loaded board is kept).
      className={collapsed ? 'qa-scoreboard--collapsed' : undefined}
      bodyClassName="qa-scoreboard-body"
      testId="qa-scoreboard"
    >
      <div className="small text-muted">{t('qa_scoreboard_intro')}</div>
      {board && <ScoreboardBody board={board} colors={colors} />}
    </PanelCard>
  );
};

export default QaScoreboard;
