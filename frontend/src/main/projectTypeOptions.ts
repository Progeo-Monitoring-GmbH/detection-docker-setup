import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { createListeners } from '../listeners';
import { tokenUserKey } from '../tokenRefresh';
import type { ProjectTypeOption } from './objektForm';
import { getProjectTypeLabel } from './projectType';

/**
 * The product choices (PROJECT_TYPE_CHOICES, GET /v1/location/project-types/):
 * the same for a whole login, so they are asked once and shared by the pages
 * that offer them (Objekt tab, Einstellungen, Anlegen) - each used to ask on
 * its own. A failed request is not fatal: the list stays empty (the
 * read-only label works from the mirrored enum, projectType.ts) and the next
 * page asks again.
 */

type OptionsState = {
  /** The login the options were asked for (tokenUserKey). */
  session: string | null;
  options: ProjectTypeOption[];
  status: 'loading' | 'ready' | 'failed';
};

const URL = '/v1/location/project-types/';
const NONE: ProjectTypeOption[] = [];

let state: OptionsState = { session: null, options: NONE, status: 'failed' };
const { subscribe, notify } = createListeners();

const setState = (next: OptionsState) => {
  state = next;
  notify();
};

const getState = () => state;

export const useProjectTypeOptions = (): ProjectTypeOption[] => {
  const auth = useAuth();
  const session = tokenUserKey(auth?.token) || null;
  const current = useSyncExternalStore(subscribe, getState);

  useEffect(() => {
    if (!session || (state.session === session && state.status !== 'failed')) {
      return;
    }
    setState({ session, options: NONE, status: 'loading' });
    const finish = (options: ProjectTypeOption[], status: OptionsState['status']) => {
      // Another login meanwhile: its own request answers.
      if (state.session === session) {
        setState({ session, options, status });
      }
    };
    void axiosConfig.perform_get(
      auth,
      URL,
      (response) => finish((response?.data?.project_types || []) as ProjectTypeOption[], 'ready'),
      () => finish(NONE, 'failed'),
    );
    // Once per login - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  return current.session === session ? current.options : NONE;
};

/** The product choices and `labelOf(value)` - the mirrored enum's label, else the backend's. */
export const useProjectTypeLabels = () => {
  const { t } = useTranslation();
  const options = useProjectTypeOptions();
  const labelOf = (value: number | null) =>
    getProjectTypeLabel(t, value, options.find((option) => option.value === value)?.label);
  return { options, labelOf };
};
