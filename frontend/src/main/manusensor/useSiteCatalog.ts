import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import {
  apiError,
  httpStatus,
  PROJECTS_URL,
  type ProjectChoice,
  type ProjectSensors,
  sensorsUrl,
} from './manusensorApi';

/** The answer for a project: its sensors or why there are none. */
type SensorsAnswer = { projekt: string; data: ProjectSensors | null; error: string | null };

const message = (error: unknown) => apiError(error)?.meldung ?? String((error as Error)?.message ?? error);

/**
 * The project picker (GET /v1/werk/projekte/) and the factory sensors of the
 * chosen project (GET /v1/werk/baustelle/<projekt>/sensor/) - a project
 * without factory sensors answers 404: an empty list, as in the app.
 */
export const useSiteCatalog = (projekt: string | null) => {
  const auth = useAuth();
  const [projects, setProjects] = useState<{ data: ProjectChoice[] | null; error: string | null }>({
    data: null,
    error: null,
  });
  const [answer, setAnswer] = useState<SensorsAnswer | null>(null);
  /** The project asked for last - an answer for an earlier one arriving late is dropped. */
  const asked = useRef<string | null>(null);

  const loadProjects = useCallback(() => {
    axiosConfig.perform_get(
      auth,
      PROJECTS_URL,
      (response: { data: { projekte: ProjectChoice[] } }) => setProjects({ data: response.data.projekte, error: null }),
      (error: unknown) => setProjects({ data: null, error: message(error) }),
    );
  }, [auth]);

  const loadSensors = useCallback(() => {
    asked.current = projekt;
    if (!projekt) {
      return;
    }
    const keep = (next: SensorsAnswer) => {
      if (asked.current === projekt) {
        setAnswer(next);
      }
    };
    axiosConfig.perform_get(
      auth,
      sensorsUrl(projekt),
      (response: { data: ProjectSensors }) => keep({ projekt, data: response.data, error: null }),
      (error: unknown) =>
        keep(
          httpStatus(error) === 404
            ? { projekt, data: { projekt, toleranz_prozent: 0, sensoren: [] }, error: null }
            : { projekt, data: null, error: message(error) },
        ),
    );
  }, [auth, projekt]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    loadSensors();
  }, [loadSensors]);

  // Only the answer for the project chosen now - an older one is still on its way or stale.
  const current = projekt && answer?.projekt === projekt ? answer : null;
  return {
    projects,
    sensors: { data: current?.data ?? null, error: current?.error ?? null, loading: Boolean(projekt) && !current },
    loadProjects,
    loadSensors,
  };
};
