import type { Dispatch, SetStateAction } from 'react';
import { Outlet } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import HubTabBar from '../components/sidebar/HubTabBar';
import LocationSidebar from '../components/sidebar/LocationSidebar';
import TopBar from '../components/topbar/TopBar';
import useMobileLayout from '../hooks/useMobileLayout';
import FavoritesBar from './FavoritesBar';
import LocationGroupBar from './LocationGroupBar';
import ImpersonationBanner from './ImpersonationBanner';
import { LocationPortalBody, LocationPortalHeader } from './LocationPortalParts';
import { isStaffUser, useRecordVisit } from './favorites';
import type { LocationDetail } from './locationTypes';
import usePortalLocation from './usePortalLocation';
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
  const auth = useAuth();
  const { id, location, setLocation, loading, noAccess, loadFailed, retry } =
    usePortalLocation();

  // The pk once loaded - the tabs only render then (NaN on the overview).
  const locationId = location?.id ?? Number.NaN;
  // The quick filter "recently visited" of the favorites bar.
  useRecordVisit(locationId);
  // Follows resizes/rotations together with the sidebar (SidebarShell).
  const mobile = useMobileLayout();
  const shown = id && !loading ? location : null;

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
        {shown && (
          <LocationPortalHeader
            location={shown}
            locationId={locationId}
            staff={isStaffUser(auth?.user)}
          />
        )}
        {/* A merged project: the plans of all its parts in one bar. */}
        {shown && <LocationGroupBar location={shown} locationId={locationId} />}
        <LocationPortalBody
          loading={loading}
          noAccess={noAccess}
          loadFailed={loadFailed}
          onRetry={retry}
        >
          {/* The hub tabs of the location list (sidebar: Objekte). */}
          <HubTabBar />
          <Outlet
            context={
              { location, locationId, setLocation } satisfies PortalOutletContext
            }
          />
        </LocationPortalBody>
      </div>
    </div>
  );
};

export default LocationPortalLayout;
