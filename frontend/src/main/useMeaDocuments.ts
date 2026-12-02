import { useCallback, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import type { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { downloadResponse } from '../helper';
import { errorReason, showRequestError } from '../components/ui/Snackbar.jsx';
import { type MeaDocument, startedJobs, STATUS_URL } from './klemmlisteModel';

type Auth = ReturnType<typeof useAuth>;
type AirtableJob = { id: string; name: string };

/** The documents (airtable_documents) of the project in `projectQuery` - fetched again when it changes. */
const useDocumentsFetch = (auth: Auth, locationId: number, staff: boolean, projectQuery: string) => {
  const [documents, setDocuments] = useState<MeaDocument[] | null>(null);
  const [projectFound, setProjectFound] = useState(true);
  // The project in Airtable (the location's Airtable link, else the project's own).
  const [projectUrl, setProjectUrl] = useState<string | null>(null);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  // The first load starts with the step (one step per location - the wizard keys it).
  const [loadingDocuments, setLoadingDocuments] = useState(staff);

  /** GET airtable_documents - `loadingDocuments` is switched on by the caller. */
  const fetchDocuments = useCallback(
    (refresh = false) => {
      if (!staff) {
        return;
      }
      void axiosConfig.perform_get(
        auth,
        `${STATUS_URL}/airtable_documents/?location_id=${locationId}${projectQuery}${refresh ? '&refresh=1' : ''}`,
        (response) => {
          setDocuments((response?.data?.documents ?? []) as MeaDocument[]);
          setProjectFound(response?.data?.project_found !== false);
          setProjectUrl(response?.data?.project_url || response?.data?.airtable_url || null);
          setDocumentsError(null);
          setLoadingDocuments(false);
        },
        (error) => {
          setDocuments([]);
          setDocumentsError(errorReason(error) || 'Airtable could not be read');
          setLoadingDocuments(false);
        },
      );
    },
    [auth, locationId, projectQuery, staff],
  );

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments]);

  const refreshDocuments = () => {
    setLoadingDocuments(true);
    fetchDocuments(true);
  };

  /** Another project is chosen: no documents until its own are read. */
  const clearDocuments = () => {
    setDocuments(null);
    setDocumentsError(null);
    setLoadingDocuments(true);
  };

  return { documents, projectFound, projectUrl, documentsError, loadingDocuments, refreshDocuments, clearDocuments };
};

/** The Airtable project's documents - the location's own or those of another project number. */
const useAirtableDocuments = (auth: Auth, locationId: number, staff: boolean) => {
  // Another Airtable project to read the documents of ('' = the location's own) - and the field's text.
  const [projectNumber, setProjectNumber] = useState('');
  const [projectInput, setProjectInput] = useState('');
  const projectQuery = projectNumber ? `&project_number=${encodeURIComponent(projectNumber)}` : '';
  const { clearDocuments, ...fetched } = useDocumentsFetch(auth, locationId, staff, projectQuery);

  /** Read the documents of the project in the field ('' or the location's own number: its own) -
   * false when it is the one shown already. */
  const switchProject = (raw: string) => {
    const next = raw.trim() === String(locationId) ? '' : raw.trim();
    setProjectInput(next);
    if (next === projectNumber) {
      return false;
    }
    clearDocuments();
    setProjectNumber(next);
    return true;
  };

  return {
    ...fetched,
    projectNumber,
    projectQuery,
    projectInput,
    setProjectInput,
    switchProject,
  };
};

/** The jobs before, without those of the same documents, and the `started` ones. */
const withStartedJobs = (current: AirtableJob[], started: ReturnType<typeof startedJobs>) => [
  ...current.filter((job) => !started.some((next) => next.source_name === job.name)),
  ...started.map((job) => ({ id: String(job.job_id), name: job.source_name })),
];

/** Reading Klemmlisten from Airtable documents (one job each); `onStarted` once they run. */
const useAirtableRead = (auth: Auth, locationId: number, projectNumber: string, onStarted: () => void) => {
  const { enqueueSnackbar } = useSnackbar();
  // Klemmlisten read from Airtable: their jobs, followed like an upload.
  const [airtableJobs, setAirtableJobs] = useState<AirtableJob[]>([]);
  // The document being read - "selected": the ticked ones together.
  const [starting, setStarting] = useState<string | null>(null);

  /** Read Klemmlisten from Airtable - each in its own job; a list read before stays (several are applied together). */
  const readFromAirtable = (chosen: MeaDocument[], key: string) => {
    setStarting(key);
    void axiosConfig.perform_post(
      auth,
      `${STATUS_URL}/klemmliste/`,
      {
        location_id: locationId,
        documents: chosen.map((document) => document.id),
        ...(projectNumber ? { project_number: projectNumber } : {}),
      },
      (response) => {
        setStarting(null);
        onStarted();
        const started = startedJobs(response?.data, chosen);
        setAirtableJobs((current) => withStartedJobs(current, started));
      },
      (error) => {
        setStarting(null);
        showRequestError(enqueueSnackbar, 'The Klemmliste could not be fetched from Airtable', error);
      },
    );
  };

  return { airtableJobs, starting, readFromAirtable };
};

/** Downloading a document, ticking several and reading Klemmlisten from them (one job each). */
const useDocumentActions = (auth: Auth, locationId: number, projectNumber: string, projectQuery: string) => {
  const [downloading, setDownloading] = useState<string | null>(null);
  // The documents ticked to be read together - picked by hand (old plannings and other PDFs are left out).
  const [selected, setSelected] = useState<string[]>([]);
  const read = useAirtableRead(auth, locationId, projectNumber, () => setSelected([]));

  const download = async (document: MeaDocument) => {
    setDownloading(document.id);
    await downloadResponse(
      auth,
      `${STATUS_URL}/airtable_documents/download/?location_id=${locationId}&document=${encodeURIComponent(document.id)}${projectQuery}`,
      document.name,
    );
    setDownloading(null);
  };

  const toggleSelected = (id: string) =>
    setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));

  return {
    downloading,
    ...read,
    selected,
    clearSelected: () => setSelected([]),
    download,
    toggleSelected,
  };
};

/**
 * The location's MEA documents and drawings from Airtable (staff only) for
 * LageplanKlemmliste: loading them (also of another project number),
 * downloading one, ticking several and reading Klemmlisten from them - each
 * read starts a job, followed like an upload (`airtableJobs`).
 */
export const useMeaDocuments = (auth: Auth, locationId: number, staff: boolean) => {
  const project = useAirtableDocuments(auth, locationId, staff);
  const actions = useDocumentActions(auth, locationId, project.projectNumber, project.projectQuery);
  return {
    ...project,
    ...actions,
    /** The documents ticked to be read together (one Klemmliste per measuring unit), in the list's order. */
    chosenDocuments: (project.documents ?? []).filter((document) => actions.selected.includes(document.id)),
    /** Another project's documents: none ticked. */
    switchProject: (raw: string) => {
      if (project.switchProject(raw)) {
        actions.clearSelected();
      }
    },
  };
};

export type MeaDocumentsState = ReturnType<typeof useMeaDocuments>;
