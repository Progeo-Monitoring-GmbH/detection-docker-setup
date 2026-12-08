import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge, ProgressBar } from 'react-bootstrap';
import {
  CheckCircleFill,
  DashCircle,
  ExclamationCircleFill,
  XCircleFill,
} from 'react-bootstrap-icons';
import { readinessLevel } from '../components/location/locationFlags';
import PanelCard from '../components/ui/kit/PanelCard';
import { formatDate } from './dateFormat';
import { repeatedTestId } from '../testIds';
import {
  AIRTABLE_FIX,
  GROUPS,
  PROGRESS_VARIANTS,
  checkDetail,
  checkPoints,
  fixPath,
  pointsFormat,
  severityOf,
} from './locationChecklistModel';
import type {
  Readiness,
  ReadinessCheck,
  Severity,
} from './locationChecklistModel';

const StatusIcon = ({ severity }: { severity: Severity }) =>
  severity === 'pass' ? (
    <CheckCircleFill
      className="checklist-icon checklist-icon--pass"
      aria-hidden
    />
  ) : severity === 'fail' ? (
    <XCircleFill className="checklist-icon checklist-icon--fail" aria-hidden />
  ) : severity === 'warn' ? (
    <ExclamationCircleFill
      className="checklist-icon checklist-icon--warn"
      aria-hidden
    />
  ) : (
    <DashCircle className="checklist-icon checklist-icon--na" aria-hidden />
  );

/** "Beheben" of the Airtable check: loads the project right here. */
type AirtableFixButton = {
  /** Airtable is configured on the server - else no "Beheben". */
  enabled: boolean;
  linking: boolean;
  preview: (id: number) => void;
};

/** "3 of 12 open · 1 warning · checked at ..." */
const OpenCountLine = ({ data }: { data: Readiness }) => {
  const { t } = useTranslation();
  const required = data.checks.filter((check) => !check.optional);
  const failed = required.filter((check) => check.status === 'fail');
  const warnings = data.checks.filter((check) => severityOf(check) === 'warn');
  return (
    <div className="small text-muted" data-testid="checklist-open-count">
      {failed.length
        ? t('readiness_open_count', {
            count: failed.length,
            total: required.length,
          })
        : warnings.length
          ? t('readiness_required_passed')
          : t('readiness_all_passed')}
      {warnings.length > 0 && (
        <>
          {' · '}
          <span data-testid="checklist-warn-count">
            {t('readiness_warn_count', { count: warnings.length })}
          </span>
        </>
      )}
      {' · '}
      {t('readiness_checked_at', { at: formatDate(data.at) })}
    </div>
  );
};

/** The score, its level and progress bar, and what is still open. */
const ChecklistSummary = ({ data }: { data: Readiness }) => {
  const { t } = useTranslation();
  const level = readinessLevel(data.score);
  return (
    <PanelCard testId="checklist-summary">
      <div className="checklist-summary">
        <div
          className={`checklist-score checklist-score--${level}`}
          data-testid="checklist-score"
        >
          {data.score}
          <span className="checklist-score-max">/100</span>
        </div>
        <div className="checklist-summary-text">
          <div className="fw-semibold" data-testid="checklist-level">
            {t(`readiness_level_${level}`)}
            {data.location.purgeable === true && (
              <Badge bg="secondary" className="ms-2 fw-normal">
                {t('location_flag_purgeable')}
              </Badge>
            )}
          </div>
          <ProgressBar
            now={data.score}
            variant={PROGRESS_VARIANTS[level] ?? 'danger'}
            className="checklist-progress"
          />
          <OpenCountLine data={data} />
          {Boolean(data.airtable_filled?.length) && (
            <div
              className="small text-info-emphasis"
              data-testid="checklist-airtable-filled"
            >
              {t('readiness_airtable_filled', {
                fields: data.airtable_filled!.join(', '),
              })}
            </div>
          )}
          <div className="small text-muted">
            {t('readiness_points_explain')}
          </div>
        </div>
      </div>
    </PanelCard>
  );
};

/** What a check adds to the score ("+12.5 points", "–" when it does not apply). */
const CheckPoints = ({
  check,
  severity,
  worth,
}: {
  check: ReadinessCheck;
  severity: Severity;
  worth: string;
}) => {
  const { t } = useTranslation();
  return (
    <span
      className={`checklist-points checklist-points--${severity}`}
      title={t(`readiness_points_${severity}`, { points: worth })}
      {...repeatedTestId('checklist-points', check.key)}
    >
      {check.status === 'na'
        ? '–'
        : t('readiness_points', {
            points: check.status === 'pass' ? `+${worth}` : worth,
          })}
    </span>
  );
};

/** A failed check: what is missing and where it is fixed. */
const FailedDetail = ({
  check,
  location,
  airtable,
}: {
  check: ReadinessCheck;
  location: Readiness['location'];
  airtable: AirtableFixButton;
}) => {
  const { t } = useTranslation();
  const path = fixPath(check.key, location);
  return (
    <div
      className="checklist-detail"
      {...repeatedTestId('checklist-detail', check.key)}
    >
      {checkDetail(t, check)}
      {check.key === AIRTABLE_FIX && airtable.enabled && (
        <button
          type="button"
          className="btn btn-link btn-sm p-0 ms-2 align-baseline"
          disabled={airtable.linking}
          title={t('readiness_airtable_fix_hint')}
          onClick={() => airtable.preview(location.id)}
          {...repeatedTestId('checklist-fix', check.key)}
        >
          {airtable.linking ? t('ui_loading') : t('readiness_fix')}
        </button>
      )}
      {path && (
        <Link
          to={path}
          // The checklist stays open to check the next point.
          target="_blank"
          rel="noopener noreferrer"
          className="ms-2"
          {...repeatedTestId('checklist-fix', check.key)}
        >
          {t('readiness_fix')}
        </Link>
      )}
    </div>
  );
};

const CheckItem = ({
  check,
  worth,
  location,
  airtable,
}: {
  check: ReadinessCheck;
  worth: string;
  location: Readiness['location'];
  airtable: AirtableFixButton;
}) => {
  const { t } = useTranslation();
  const severity = severityOf(check);
  return (
    <li
      className={`checklist-item checklist-item--${severity}`}
      {...repeatedTestId('checklist-check', check.key)}
      data-status={check.status}
      data-severity={severity}
    >
      <StatusIcon severity={severity} />
      <div className="checklist-item-body">
        <div>
          <span className="checklist-item-title">
            {t(`readiness_check_${check.key}`)}
          </span>
          {check.optional && (
            <span className="checklist-optional">
              {t('readiness_optional')}
            </span>
          )}
          <CheckPoints check={check} severity={severity} worth={worth} />
        </div>
        {check.status === 'fail' && (
          <FailedDetail check={check} location={location} airtable={airtable} />
        )}
        {check.status === 'na' && (
          <div className="checklist-detail">{t('readiness_na')}</div>
        )}
      </div>
    </li>
  );
};

/** One location's checklist: the summary, then the checks by group. */
export const ChecklistDetails = ({
  data,
  airtable,
}: {
  data: Readiness;
  airtable: AirtableFixButton;
}) => {
  const { t } = useTranslation();
  const points = checkPoints(data.checks);
  return (
    <>
      <ChecklistSummary data={data} />
      {GROUPS.map((group) => {
        const checks = data.checks.filter((check) => check.group === group);
        if (!checks.length) {
          return null;
        }
        return (
          <PanelCard
            key={group}
            title={t(`readiness_group_${group}`)}
            testId={`checklist-group-${group}`}
          >
            <ul className="checklist-list">
              {checks.map((check) => (
                <CheckItem
                  key={check.key}
                  check={check}
                  worth={pointsFormat.format(points.get(check.key) ?? 0)}
                  location={data.location}
                  airtable={airtable}
                />
              ))}
            </ul>
          </PanelCard>
        );
      })}
    </>
  );
};
