import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from './dateFormat';
import {
  OTHER_COLOR,
  awardLabel,
  formatPoints,
  formatScore,
  totalAt,
  type QaAward,
  type QaUser,
  type Scoreboard,
} from './qaScoreboardData';

/** The value readout - always in the plot's top left corner, not at the pointer. */
const Readout = ({
  children,
  testId,
}: {
  children: ReactNode;
  testId: string;
}) =>
  children ? (
    <div className="qa-scoreboard-readout" data-testid={testId}>
      {children}
    </div>
  ) : null;

/** The hovered day of the mean plot. */
export const MeanReadout = ({ day }: { day: Scoreboard['mean'][number] | null }) => {
  const { t } = useTranslation();
  return (
    <Readout testId="qa-mean-readout">
      {day && (
        <>
          <div>
            <strong>{formatScore(day.score)}</strong> / 100
          </div>
          <div className="qa-scoreboard-readout-muted">
            {formatDate(`${day.day}T12:00:00`, 'date')} ·{' '}
            {t('qa_mean_locations', { count: day.locations })}
          </div>
        </>
      )}
    </Readout>
  );
};

export type PointsHover = { userId: number; time: number; award: QaAward | null };

// One readout, every staff member at that time - the hovered one first.
const readoutRows = (scorers: QaUser[], hovered: PointsHover) =>
  scorers
    .map((user) => ({ user, total: totalAt(user.awards, hovered.time) }))
    .sort((a, b) =>
      a.user.id === hovered.userId
        ? -1
        : b.user.id === hovered.userId
          ? 1
          : b.total - a.total,
    )
    .slice(0, 5);

/** The hovered time of the points plot: the fix under the pointer and the top totals then. */
export const PointsReadout = ({
  hovered,
  scorers,
  colors,
}: {
  hovered: PointsHover | null;
  scorers: QaUser[];
  colors: Map<number, string>;
}) => {
  const { t } = useTranslation();
  return (
    <Readout testId="qa-points-readout">
      {hovered && (
        <>
          <div className="qa-scoreboard-readout-muted">
            {formatDate(new Date(hovered.time).toISOString())}
          </div>
          {hovered.award && (
            <div className="qa-scoreboard-readout-muted">
              <strong>+{formatPoints(hovered.award.points)}</strong> ·{' '}
              {awardLabel(t, hovered.award)}
            </div>
          )}
          {readoutRows(scorers, hovered).map(({ user, total }) => (
            <div
              key={user.id}
              className={
                user.id === hovered.userId
                  ? 'qa-scoreboard-readout-row is-active'
                  : 'qa-scoreboard-readout-row'
              }
            >
              <span
                className="qa-scoreboard-swatch"
                style={{
                  backgroundColor: colors.get(user.id) ?? OTHER_COLOR,
                }}
                aria-hidden="true"
              />
              <strong>{formatPoints(total)}</strong>
              <span className="qa-scoreboard-readout-muted">
                {user.username}
              </span>
            </div>
          ))}
        </>
      )}
    </Readout>
  );
};

/** The shared legend - hovering or focusing an entry highlights that staff member. */
export const ScoreboardLegend = ({
  scorers,
  colors,
  active,
  onActive,
}: {
  scorers: QaUser[];
  colors: Map<number, string>;
  active: number | null;
  onActive: (userId: number | null) => void;
}) => (
  <div
    className="qa-scoreboard-legend"
    data-testid="qa-scoreboard-legend"
  >
    {scorers.map((user) => (
      <button
        key={user.id}
        type="button"
        className={
          active === user.id
            ? 'qa-scoreboard-legend-item is-active'
            : active != null
              ? 'qa-scoreboard-legend-item is-dimmed'
              : 'qa-scoreboard-legend-item'
        }
        onMouseEnter={() => onActive(user.id)}
        onMouseLeave={() => onActive(null)}
        onFocus={() => onActive(user.id)}
        onBlur={() => onActive(null)}
      >
        <span
          className="qa-scoreboard-swatch"
          style={{
            backgroundColor: colors.get(user.id) ?? OTHER_COLOR,
          }}
          aria-hidden="true"
        />
        {user.username}
        <span className="qa-scoreboard-legend-value">
          {formatPoints(user.total)}
        </span>
      </button>
    ))}
  </div>
);
