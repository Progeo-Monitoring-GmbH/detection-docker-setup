import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import {
  AIRTABLE_PROJECTS_URL,
  airtableImportUrl,
  type DmImportPreview,
  type DmImportResult,
  type DmProject,
} from './factorySensors';
import { ALL, type ImportFilter } from './FactorySensorImportParts';

type Failure = {
  response?: { data?: { meldung?: string } };
  message?: string;
};

const message = (failure: Failure, fallback: string) =>
  failure?.response?.data?.meldung || failure?.message || fallback;

type SetError = (error: string | null) => void;

/** The projects with production orders in Airtable - null while loading. */
const useDmProjects = (setError: SetError) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [projects, setProjects] = useState<DmProject[] | null>(null);

  useEffect(() => {
    axiosConfig.perform_get(
      auth,
      AIRTABLE_PROJECTS_URL,
      (response: { data: { projekte: DmProject[] } }) =>
        setProjects(response.data.projekte),
      (failure: Failure) => {
        setProjects([]);
        setError(message(failure, t('fs_import_load_failed')));
      },
    );
  }, [auth, setError, t]);

  return projects;
};

/** What the import would do with the project's rows - null until it is the project's. */
const useImportPreview = (project: string, setError: SetError) => {
  const { t } = useTranslation();
  const auth = useAuth();
  // The newest answer - shown only while it is the chosen project's.
  const [loaded, setLoaded] = useState<DmImportPreview | null>(null);

  useEffect(() => {
    if (!project) {
      return;
    }
    let current = true;
    axiosConfig.perform_get(
      auth,
      airtableImportUrl(project),
      (response: { data: DmImportPreview }) => {
        if (current) {
          setLoaded(response.data);
        }
      },
      (failure: Failure) => {
        if (current) {
          setError(message(failure, t('fs_import_load_failed')));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [auth, project, setError, t]);

  return loaded && loaded.projekt === project ? loaded : null;
};

/**
 * The Airtable import of one project: the projects to pick from, the chosen
 * one's preview (and its action filter), and the import itself (onImported
 * once it is done).
 */
export const useAirtableImport = (
  initialProject: string | undefined,
  onImported: () => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [project, setProject] = useState(initialProject ?? '');
  const [filter, setFilter] = useState<ImportFilter>(ALL);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projects = useDmProjects(setError);
  const preview = useImportPreview(project, setError);
  const loading = !!project && !preview && !error;

  // Another project starts with all its rows shown.
  const choose = (value: string) => {
    setProject(value);
    setFilter(ALL);
    setError(null);
  };

  const send = () => {
    setSaving(true);
    setError(null);
    axiosConfig.perform_post(
      auth,
      airtableImportUrl(project),
      {},
      (response: { data: DmImportResult }) => {
        setSaving(false);
        enqueueSnackbar(t('fs_import_done', response.data), {
          variant: 'success',
        });
        (response.data.standorte ?? []).forEach((location) =>
          enqueueSnackbar(t('fs_import_location_created', location), {
            variant: 'info',
          }),
        );
        onImported();
      },
      (failure: Failure) => {
        setSaving(false);
        setError(message(failure, t('fs_save_failed')));
      },
    );
  };

  return {
    projects,
    project,
    choose,
    preview,
    filter,
    setFilter,
    loading,
    saving,
    error,
    send,
  };
};
