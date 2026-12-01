/**
 * How far the training data of the leak model has come (GET /v1/measure-events/training/,
 * backend training_stats): the rated leak sensors and the "Definitiv" among them against
 * their goals, the evaluation set rated twice, the reviewers' agreement, all rated sensors.
 */
import { useTranslation } from 'react-i18next';
import KpiStrip from '../../components/ui/kit/KpiStrip';
import type { TrainingStats } from './measureEvents';

/** The answer has the figures (another answer - an error page, a test's - shows nothing). */
const complete = (stats: unknown): stats is TrainingStats =>
  Boolean(
    stats &&
    typeof stats === 'object' &&
    'goals' in stats &&
    'classes' in stats &&
    'evaluation' in stats &&
    'agreement' in stats,
  );

export const MeasureEventsTraining = ({ stats }: { stats: unknown }) => {
  const { t } = useTranslation();
  if (!complete(stats)) {
    return null;
  }
  const leak = stats.classes.leak ?? { sensors: 0, definite: 0, excluded: 0 };
  const { agreement, evaluation, goals } = stats;
  return (
    <div className="me-training" data-testid="measure-events-training">
      <div className="me-training-title">{t('me_train_title')}</div>
      <KpiStrip
        testId="measure-events-training-kpis"
        tiles={[
          {
            label: t('me_train_leak'),
            value: String(leak.sensors),
            unit: `/ ${goals.leak_sensors}`,
            note: t('me_train_leak_note', {
              definite: leak.definite,
              excluded: leak.excluded,
            }),
            testId: 'me-train-leak',
          },
          {
            label: t('me_train_definite'),
            value: String(leak.definite),
            unit: `/ ${goals.leak_definite}`,
            testId: 'me-train-definite',
          },
          {
            label: t('me_train_evaluation'),
            value: String(evaluation.complete),
            unit: `/ ${goals.evaluation_complete}`,
            note: t('me_train_evaluation_note', {
              started: evaluation.started,
            }),
            testId: 'me-train-evaluation',
          },
          {
            label: t('me_train_agreement'),
            value: agreement.pairs
              ? `${Math.round((agreement.agree / agreement.pairs) * 100)} %`
              : '–',
            note: t('me_train_agreement_note', { count: agreement.pairs }),
            testId: 'me-train-agreement',
          },
          {
            label: t('me_train_rated'),
            value: String(stats.rated_sensors),
            note: t('me_train_reviewers', { count: stats.reviewers }),
            testId: 'me-train-rated',
          },
        ]}
      />
    </div>
  );
};
