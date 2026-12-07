import { useEffect, useState } from 'react';
import { useLocation as useRouterLocation } from 'react-router';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { openLocationId } from '../../main/portalNav';
import type { LocationDetail } from '../../main/locationTypes';
import { useLatestRef } from '../ui/useLatestRef';

/** The requests below run per location - `auth` changes with the path. */
const useAuthRef = () => useLatestRef(useAuth());

/**
 * The location the sidebar links to: the open portal location, else the one
 * a page shows by ?location=.
 */
export const useSidebarLocation = (
  portalLocation: LocationDetail | null,
  portalLocationId: number | null,
) => {
  const routerLocation = useRouterLocation();
  const authRef = useAuthRef();
  // Outside the portal a page may still show one location by ?location=
  // (/device/overview?location=12, the checklist, the Lageplan wizard): its
  // links (Status, Objektinfos, ...) are there too. Shown once the location
  // has loaded - a location the user can't open gets no links.
  const queryLocationId =
    portalLocationId == null
      ? openLocationId(routerLocation.pathname, routerLocation.search)
      : null;
  const [queryLocation, setQueryLocation] = useState<LocationDetail | null>(
    null,
  );
  useEffect(() => {
    if (queryLocationId == null) {
      return;
    }
    void axiosConfig.perform_get(
      authRef.current,
      `/v1/location/${queryLocationId}/`,
      (response) =>
        setQueryLocation((response?.data || null) as LocationDetail | null),
      () => setQueryLocation(null),
    );
  }, [queryLocationId, authRef]);
  const location =
    portalLocation ??
    (queryLocationId != null && queryLocation?.id === queryLocationId
      ? queryLocation
      : null);
  const locationId = portalLocationId ?? (location ? queryLocationId : null);
  return { location, locationId };
};

/**
 * The open alarm clusters of the location - once per location: hasPermission
 * is a new function on every render, and `auth` changes with the path -
 * neither is a reason to ask again.
 */
export const useOpenClusterCount = (
  locationId: number | null,
  canSeeMeasurements: boolean,
) => {
  const authRef = useAuthRef();
  // The open alarm clusters of the location they were counted for.
  const [clusterCount, setClusterCount] = useState<{
    locationId: number;
    count: number | null;
  } | null>(null);
  useEffect(() => {
    if (!locationId || !canSeeMeasurements) {
      return;
    }
    // Joins the status page's own request of the clusters (useAlarmClusters).
    void axiosConfig.perform_get_shared(
      authRef.current,
      `/v1/alarm/clusters/?location=${locationId}&days=90`,
      (response) => {
        const clusters = (response?.data?.clusters || []) as {
          state: string;
        }[];
        setClusterCount({
          locationId,
          count: clusters.filter((cluster) => cluster.state !== 'geloest')
            .length,
        });
      },
      () => setClusterCount({ locationId, count: null }),
    );
  }, [canSeeMeasurements, locationId, authRef]);
  return locationId &&
    canSeeMeasurements &&
    clusterCount?.locationId === locationId
    ? clusterCount.count
    : null;
};

/**
 * Everyone's location count: the "Objektverwaltung" list is pointless for
 * a single location. Once per login - not on every path change.
 */
export const useLocationCount = (canListLocations: boolean) => {
  const authRef = useAuthRef();
  const [fetchedLocationCount, setLocationCount] = useState<number | null>(
    null,
  );
  useEffect(() => {
    if (!canListLocations) {
      return;
    }
    // Shared: the page behind (overview, a picker) asks for the same list.
    void axiosConfig.perform_get_shared(
      authRef.current,
      '/v1/location/min/',
      (response) =>
        setLocationCount(((response?.data || []) as unknown[]).length),
      () => setLocationCount(null),
    );
  }, [canListLocations, authRef]);
  return canListLocations ? fetchedLocationCount : null;
};
