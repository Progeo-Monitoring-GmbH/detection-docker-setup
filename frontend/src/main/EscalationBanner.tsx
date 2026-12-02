import { useEffect, useState } from 'react';
import { Button } from 'react-bootstrap';
import { ExclamationTriangleFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import EscalationStatusBadge from './EscalationStatusBadge';
import { ESCALATION_URL, escalationPath, type Escalation } from './escalations';
import { staffFlags } from './access';
import { statusViewPath } from './statusViewState';
import CreateEscalationModal from './EscalationBannerCreate';
import './Escalation.css';

/** The location's open escalation (null: none) - undefined until it is known. */
const useOpenEscalation = (locationId: number, isStaff: boolean) => {
  const auth = useAuth();
  const [loaded, setLoaded] = useState<{
    locationId: number;
    escalation: Escalation | null;
  } | null>(null);
  const open =
    loaded?.locationId === locationId ? loaded.escalation : undefined;
  const setOpen = (escalation: Escalation | null) =>
    setLoaded({ locationId, escalation });

  useEffect(() => {
    if (!isStaff || !locationId) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      `${ESCALATION_URL}?state=open&location=${locationId}`,
      (response) =>
        setLoaded({
          locationId,
          escalation:
            ((response?.data?.escalations ?? []) as Escalation[])[0] ?? null,
        }),
      () => setLoaded({ locationId, escalation: null }),
    );
    // Once per location - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, locationId]);

  return { open, setOpen };
};

/**
 * Staff and superusers only, at the top of the project portal: whether the
 * project is in escalation (its open escalation, linked to the Escalations
 * page) - otherwise "Create Escalation". Nobody else sees that a project is
 * escalated here.
 */
const EscalationBanner = ({ locationId }: { locationId: number }) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const isStaff = staffFlags(auth?.user).isStaffOrSuperuser;
  const { open, setOpen } = useOpenEscalation(locationId, isStaff);
  const [creating, setCreating] = useState(false);

  if (!isStaff || open === undefined) {
    return null;
  }

  if (open) {
    return <OpenEscalationBanner open={open} />;
  }

  return (
    <>
      <div className="d-flex justify-content-end">
        <Button
          size="sm"
          variant="outline-danger"
          onClick={() => setCreating(true)}
          data-testid="escalation-create"
        >
          <ExclamationTriangleFill className="me-1" />
          {t('escalation_create')}
        </Button>
      </div>
      {creating && (
        <CreateEscalationModal
          locationId={locationId}
          onClose={() => setCreating(false)}
          onCreated={(escalation) => {
            setCreating(false);
            setOpen(escalation);
          }}
        />
      )}
    </>
  );
};

/** The project is in escalation: its title, status, assignee and the links. */
const OpenEscalationBanner = ({ open }: { open: Escalation }) => {
  const { t } = useTranslation();
  return (
    <div
      className="d-flex flex-wrap align-items-center gap-2 escalation-banner"
      data-testid="escalation-banner"
    >
      <ExclamationTriangleFill />
      <strong>{t('escalation_banner_title')}</strong>
      <span>{open.title}</span>
      <EscalationStatusBadge
        status={open.status}
        testId="escalation-banner-status"
      />
      <span className="small">
        · {open.assigned_to_name ?? t('escalation_unassigned')}
      </span>
      {open.view_state && (
        <Link
          className="ms-auto small fw-semibold escalation-banner-link"
          to={statusViewPath(
            { id: open.location, project_id: open.project_id },
            open.view_state,
          )}
          data-testid="escalation-banner-view"
        >
          {t('escalation_view_open')}
        </Link>
      )}
      <Link
        className={`${open.view_state ? '' : 'ms-auto '}small fw-semibold escalation-banner-link`}
        to={escalationPath(open.id)}
        data-testid="escalation-banner-open"
      >
        {t('escalation_banner_open')}
      </Link>
    </div>
  );
};

export default EscalationBanner;
