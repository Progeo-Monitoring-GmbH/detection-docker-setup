import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';

type MeasureEventsLinkProps = {
  /** Staff or superuser - the measure events page is theirs. */
  isStaff: boolean;
  projectId?: number | null;
};

/** Staff only: opens the measure events (disturbance or leak?) of the
 * location's project. */
const MeasureEventsLink = ({ isStaff, projectId }: MeasureEventsLinkProps) => {
  const { t } = useTranslation();
  if (!isStaff || projectId == null) {
    return null;
  }
  return (
    <Link
      to={`/staff/measure-events/?project=${projectId}`}
      className="btn btn-outline-secondary btn-sm align-self-start"
    >
      {t('me_open_from_analysis')}
    </Link>
  );
};

export default MeasureEventsLink;
