import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { Alert, Button, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  showErrorBar,
  showRequestError,
} from '../components/ui/Snackbar.jsx';
import HubTabBar from '../components/sidebar/HubTabBar';
import LocationSidebar from '../components/sidebar/LocationSidebar';
import TopBar from '../components/topbar/TopBar';
import useMobileLayout from '../hooks/useMobileLayout';
import EscalationBanner from './EscalationBanner';
import FavoriteStar from './FavoriteStar';
import LocationAdminActions from './LocationAdminActions';
import FavoritesBar from './FavoritesBar';
import LocationGroupBar from './LocationGroupBar';
import ImpersonationBanner from './ImpersonationBanner';
import { isStaffUser, useRecordVisit } from './favorites';
import type { LocationDetail } from './locationTypes';
import { getProjectTypeLabel } from './projectType';
import './LocationPortalLayout.css';

export type PortalOutletContext = {
  location: LocationDetail | null;
  locationId: number;
  setLocation: Dispatch<SetStateAction<LocationDetail | null>>;
};

/**
 * Shell for the object/location monitoring portal: loads the location once
 * - /project/:projectId/... the project's main location (GET
 * /v1/location/project/<nr>/), /location/:id/... any location by pk (a
 * duplicate number, none at all; a main location's pk URL is forwarded to
 * its number) - renders the sidebar, and hands location/locationId (its pk,
 * what the API takes)
 * down to whichever section route is active via <Outlet context>. Replaces
 * the old LocationDetailView.tsx, which did this fetch itself and switched
 * between tabs internally instead of via routes.
 */
const LocationPortalLayout = () => {
  // /project/:projectId/... (the main location of the number) or /location/:id/... (pk).
  const { projectId, id: pk } = useParams();
  const id = projectId ?? pk;
  const url = projectId ? `/v1/location/project/${projectId}/` : `/v1/location/${pk}/`;
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();

  const [location, setLocation] = useState<LocationDetail | null>(null);
  const [loading, setLoading] = useState(Boolean(id));
  // The location answered 403/404: another account's, or outside the user's
  // access - one notice instead of tabs that load nothing.
  const [noAccess, setNoAccess] = useState(false);
  // "Erneut versuchen" after a failed load asks again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setNoAccess(false);
    if (!id) {
      setLocation(null);
      setLoading(false);
      return;
    }
    setLocation(null);
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      url,
      (response) => {
        const loaded = (response?.data || null) as LocationDetail | null;
        if (pk && loaded?.project_main && loaded.project_id != null) {
          // Its number opens it: the project number's URL, same page.
          navigate(
            `${pathname.replace(/^\/location\/\d+/, `/project/${loaded.project_id}`)}${search}${hash}`,
            { replace: true },
          );
          return;
        }
        setLocation(loaded);
        setLoading(false);
      },
      (error) => {
        const status = error?.response?.status;
        if (status === 404) {
          // Not among the user's locations (the backend can't tell "not
          // there" from "not yours").
          setNoAccess(true);
          showErrorBar(enqueueSnackbar, t('location_no_access'));
        } else {
          // A 403's toast comes from axiosConfig (this one stays silent).
          setNoAccess(status === 403);
          showRequestError(enqueueSnackbar, 'Could not load location', error);
        }
        setLoading(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, attempt]);

  // The pk once loaded - the tabs only render then (NaN on the overview).
  const locationId = location?.id ?? Number.NaN;
  // The location didn't load (a server error, no connection): no tabs - with
  // no pk all they could ask for is /v1/location/NaN/...
  const loadFailed = Boolean(id) && !loading && !noAccess && !location;
  // The quick filter "recently visited" of the favorites bar.
  useRecordVisit(locationId);
  // Follows resizes/rotations together with the sidebar (SidebarShell).
  const mobile = useMobileLayout();
  const staff = isStaffUser(auth?.user);
  // "#4711 · smartex® dm" and "Street 1, 12345 City" under the name.
  const projectLine = [
    location?.project_id != null ? `#${location.project_id}` : null,
    location?.project_type != null
      ? getProjectTypeLabel(t, location.project_type)
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const addressLine = [
    location?.address,
    [location?.plz, location?.city].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div
      className={`portal-layout${mobile ? ' portal-layout--mobile' : ''}`}
      data-testid="location-portal"
    >
      <LocationSidebar
        location={id ? location : null}
        locationId={id ? locationId : null}
      />
      <div className="portal-content" data-testid="location-portal-content">
        <TopBar />
        <ImpersonationBanner />
        <FavoritesBar />
        {id && !loading && location && (
          // The big star pins the location; staff also see its escalation.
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
        )}
        {/* A merged project: the plans of all its parts in one bar. */}
        {id && !loading && location && (
          <LocationGroupBar location={location} locationId={locationId} />
        )}
        {loading ? (
          <div
            className="d-flex justify-content-center py-5 text-muted"
            data-testid="location-portal-loading"
          >
            <Spinner animation="border" className="me-2" />
          </div>
        ) : noAccess ? (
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
        ) : loadFailed ? (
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
              onClick={() => setAttempt((count) => count + 1)}
              data-testid="location-load-retry"
            >
              {t('location_load_retry')}
            </Button>
          </Alert>
        ) : (
          <>
            {/* The hub tabs of the location list (sidebar: Objekte). */}
            <HubTabBar />
            <Outlet
              context={
                {
                  location,
                  locationId,
                  setLocation,
                } satisfies PortalOutletContext
              }
            />
          </>
        )}
      </div>
    </div>
  );
};

export default LocationPortalLayout;
