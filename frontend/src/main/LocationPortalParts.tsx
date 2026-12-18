import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Alert, Button, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import EscalationBanner from './EscalationBanner';
import FavoriteStar from './FavoriteStar';
import LocationAdminActions from './LocationAdminActions';
import type { LocationDetail } from './locationTypes';
import { getProjectTypeLabel } from './projectType';

/** "#4711 · smartex® dm" under the name. */
const projectLineOf = (location: LocationDetail, t: (key: string) => string) =>
  [
    location.project_id != null ? `#${location.project_id}` : null,
    location.project_type != null
      ? getProjectTypeLabel(t, location.project_type)
      : null,
  ]
    .filter(Boolean)
    .join(' · ');

/** "Street 1, 12345 City" under the name. */
const addressLineOf = (location: LocationDetail) =>
  [location.address, [location.plz, location.city].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');

/** The big star, name, number/type and address of the location; staff also see its escalation. */
export const LocationPortalHeader = ({
  location,
  locationId,
  staff,
}: {
  location: LocationDetail;
  locationId: number;
  staff: boolean;
}) => {
  const { t } = useTranslation();
  const projectLine = projectLineOf(location, t);
  const addressLine = addressLineOf(location);
  return (
    <div className="portal-header" data-testid="location-portal-header">
      <FavoriteStar locationId={locationId} size={40} />
      {/* Which object this is - on every tab, for everyone (the tabs show no name of their own). */}
      <div className="portal-title" data-testid="portal-location-title">
        <div
          className="fw-semibold text-truncate portal-title-name"
          title={location.name ?? undefined}
          data-testid="location-portal-name"
        >
          {location.name || location.project_id || locationId}
        </div>
        {projectLine && (
          <div
            className="small text-muted text-truncate"
            data-testid="location-portal-project"
          >
            {projectLine}
          </div>
        )}
        {addressLine && (
          <div
            className="small text-muted text-truncate"
            title={addressLine}
            data-testid="location-portal-address"
          >
            {addressLine}
          </div>
        )}
      </div>
      {staff && (
        <div
          className="portal-escalation"
          data-testid="location-portal-escalation"
        >
          <EscalationBanner locationId={locationId} />
        </div>
      )}
      {/* Staff: edit / delete in the Django admin - beside the escalation, on every tab. */}
      <LocationAdminActions locationId={locationId} />
    </div>
  );
};

/** The 403/404 notice: another account's location, or outside the user's access. */
const NoAccessAlert = () => {
  const { t } = useTranslation();
  return (
    <Alert
      variant="warning"
      className="portal-no-access"
      data-testid="location-no-access"
    >
      <div className="fw-semibold">{t('location_no_access')}</div>
      <div className="small">{t('location_no_access_hint')}</div>
      <Link
        to="/"
        className="btn btn-outline-secondary btn-sm portal-no-access-home"
        data-testid="location-no-access-home"
      >
        {t('location_no_access_home')}
      </Link>
    </Alert>
  );
};

/** The location didn't load (a server error, no connection) - with a retry. */
const LoadFailedAlert = ({ onRetry }: { onRetry: () => void }) => {
  const { t } = useTranslation();
  return (
    <Alert
      variant="danger"
      className="portal-no-access"
      data-testid="location-load-failed"
    >
      <div className="fw-semibold">{t('location_load_failed')}</div>
      <div className="small">{t('location_load_failed_hint')}</div>
      <Button
        variant="outline-secondary"
        size="sm"
        className="portal-no-access-home"
        onClick={onRetry}
        data-testid="location-load-retry"
      >
        {t('location_load_retry')}
      </Button>
    </Alert>
  );
};

/** Spinner, a notice, or (loaded) the children - the tabs and the active section route. */
export const LocationPortalBody = ({
  loading,
  noAccess,
  loadFailed,
  onRetry,
  children,
}: {
  loading: boolean;
  noAccess: boolean;
  loadFailed: boolean;
  onRetry: () => void;
  children: ReactNode;
}) => {
  if (loading) {
    return (
      <div
        className="d-flex justify-content-center py-5 text-muted"
        data-testid="location-portal-loading"
      >
        <Spinner animation="border" className="me-2" />
      </div>
    );
  }
  if (noAccess) return <NoAccessAlert />;
  if (loadFailed) return <LoadFailedAlert onRetry={onRetry} />;
  return children;
};
