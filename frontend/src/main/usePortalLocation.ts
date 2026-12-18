import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  showErrorBar,
  showRequestError,
} from '../components/ui/Snackbar.jsx';
import type { LocationDetail } from './locationTypes';

/** The portal's location of the route (/project/:projectId/... or /location/:id/...) and its load state. */
const usePortalLocation = () => {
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

  // The location didn't load (a server error, no connection): no tabs - with
  // no pk all they could ask for is /v1/location/NaN/...
  const loadFailed = Boolean(id) && !loading && !noAccess && !location;
  const retry = () => setAttempt((count) => count + 1);

  return { id, location, setLocation, loading, noAccess, loadFailed, retry };
};

export default usePortalLocation;
