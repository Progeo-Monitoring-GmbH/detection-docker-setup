import { useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  errorReason,
  showInfoBar,
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { repeatedTestId } from '../testIds';
import { LANGUAGES, languageCode, type LanguageCode } from '../components/ui/LanguageSwitch';
import BadgePicker from '../components/ui/kit/BadgePicker';

/* The approve / reject dialog of the access requests (StaffAccessRequests.tsx). */

type AccessRequestStatus =
  'unverified' | 'pending' | 'approved' | 'rejected';

export type AccessRequest = {
  id: number;
  status: AccessRequestStatus;
  first_name: string;
  last_name: string;
  company: string;
  email: string;
  phone: string;
  project: string;
  message: string;
  created: string | null;
  verified_at: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  review_note: string;
  user_id: number | null;
  /** Preselected mail language: the form's, else German. */
  language?: LanguageCode;
};

type Decision = { request: AccessRequest; action: 'approve' | 'reject' };

/** A project of the project search (/v1/location/project-search/) - or just
 * a number typed in (then without names: checked on approval). */
export type ProjectChoice = {
  project_id: number;
  names?: string[];
  cities?: string[];
  accounts?: string[];
  locations?: number;
};

type AccountChoice = { id: number; name: string };

/** Project numbers in typed or pasted text ("4711, 4712 / 4713") - 3 digits at least. */
export const projectNumbersIn = (text: string): ProjectChoice[] =>
  Array.from(new Set((text.match(/\d{3,}/g) ?? []).map(Number))).map((projectId) => ({ project_id: projectId }));

/** What an approval with project numbers granted (helper/location_access.py). */
type GrantedProjects = {
  granted: number[];
  existing: number[];
  missing: number[];
};

/** "Granted: 4711 · already there: 4712 · unknown: 4713" - the parts that apply. */
const grantedProjectsText = (t: TFunction, projects: GrantedProjects) =>
  (
    [
      ['staff_requests_projects_granted', projects.granted],
      ['staff_requests_projects_existing', projects.existing],
      ['staff_requests_projects_missing', projects.missing],
    ] as const
  )
    .filter(([, ids]) => ids?.length)
    .map(([key, ids]) => t(key, { ids: ids.join(', ') }))
    .join(' · ');

/** The accounts to pick from - loaded once, when the first approval opens. */
const useAccountChoices = () => {
  const auth = useAuth();
  const [allAccounts, setAllAccounts] = useState<AccountChoice[] | null>(null);

  const loadAccounts = () => {
    if (allAccounts !== null) {
      return;
    }
    setAllAccounts([]);
    void axiosConfig.perform_get(
      auth,
      // /staff/ never shows the demo account (DemoDB).
      '/v1/location/accounts/?demo=0',
      (result) => setAllAccounts((result?.data?.accounts ?? []) as AccountChoice[]),
      () => setAllAccounts(null),
    );
  };

  const searchAccounts = (text: string) => {
    const needle = text.toLowerCase();
    return (allAccounts ?? []).filter((account) => (account.name || '').toLowerCase().includes(needle));
  };

  return { loadAccounts, searchAccounts };
};

/**
 * The decision being made: its note, projects, accounts and mail language
 * - reset with every opening - and sending it. `onDecided` once it went through.
 */
export const useDecision = (onDecided: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState('');
  const [projects, setProjects] = useState<ProjectChoice[]>([]);
  // The accounts the user becomes a member of (all their locations).
  const [accounts, setAccounts] = useState<AccountChoice[]>([]);
  const [language, setLanguage] = useState<LanguageCode>('de');
  const [decisionError, setDecisionError] = useState('');
  const [busy, setBusy] = useState(false);
  const { loadAccounts, searchAccounts } = useAccountChoices();

  const openDecision = (request: AccessRequest, action: Decision['action']) => {
    setNote('');
    setProjects([]);
    setAccounts([]);
    if (action === 'approve') {
      loadAccounts();
    }
    setDecisionError('');
    setLanguage(languageCode(request.language) ?? 'de');
    setDecision({ request, action });
  };

  /** What the server granted besides the decision: projects, account memberships. */
  const reportGranted = (data: Record<string, unknown> | undefined) => {
    const granted = data?.projects as GrantedProjects | null | undefined;
    const text = granted ? grantedProjectsText(t, granted) : '';
    if (text) {
      showInfoBar(enqueueSnackbar, text);
    }
    const memberOf = (data?.accounts ?? []) as string[];
    if (memberOf.length) {
      showInfoBar(enqueueSnackbar, t('staff_requests_accounts_granted', { accounts: memberOf.join(', ') }));
    }
  };

  const submitDecision = () => {
    if (!decision) {
      return;
    }
    const approve = decision.action === 'approve';
    setBusy(true);
    setDecisionError('');
    void axiosConfig.perform_post(
      auth,
      `/api/auth-support/staff/access-requests/${decision.request.id}/${decision.action}/`,
      approve
        ? {
            note,
            project_ids: projects.map((project) => project.project_id),
            account_ids: accounts.map((account) => account.id),
            language,
          }
        : { note, language },
      (result) => {
        showSuccessBar(
          enqueueSnackbar,
          approve ? t('staff_requests_approved') : t('staff_requests_rejected'),
        );
        reportGranted(result?.data);
        setBusy(false);
        setDecision(null);
        onDecided();
      },
      (error) => {
        if (error?.response?.data?.unknown_projects || error?.response?.data?.unknown_accounts) {
          // Shown in the dialog, which stays open for the correction.
          setDecisionError(errorReason(error));
        } else {
          showRequestError(
            enqueueSnackbar,
            t('staff_requests_decision_error'),
            error,
          );
        }
        setBusy(false);
      },
    );
  };

  /** A change of the picked projects or accounts clears the last refusal. */
  const pickProjects = (next: ProjectChoice[]) => {
    setProjects(next);
    setDecisionError('');
  };
  const pickAccounts = (next: AccountChoice[]) => {
    setAccounts(next);
    setDecisionError('');
  };

  return {
    decision,
    close: () => setDecision(null),
    note,
    setNote,
    projects,
    setProjects,
    pickProjects,
    accounts,
    pickAccounts,
    searchAccounts,
    language,
    setLanguage,
    decisionError,
    busy,
    openDecision,
    submitDecision,
  };
};
type DecisionState = ReturnType<typeof useDecision>;

/** The projects (searched, typed or suggested from the request) and accounts an approval grants. */
const ApprovalGrants = ({
  form,
  request,
}: {
  form: DecisionState;
  request: AccessRequest;
}) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { projects, decisionError } = form;

  const searchProjects = (text: string) =>
    new Promise<ProjectChoice[]>((resolve) => {
      void axiosConfig.perform_get(
        auth,
        `/v1/location/project-search/?q=${encodeURIComponent(text)}`,
        (result) => resolve((result?.data?.projects ?? []) as ProjectChoice[]),
        () => resolve([]),
      );
    });

  return (
    <>
      <Form.Group className="mb-3">
        <Form.Label>{t('staff_requests_projects')}</Form.Label>
        <BadgePicker<ProjectChoice>
          selected={projects}
          onChange={form.pickProjects}
          keyOf={(project) => project.project_id}
          badgeLabel={(project) => (
            <>
              <strong>{project.project_id}</strong>
              {project.names?.length ? ` · ${project.names[0]}` : ''}
            </>
          )}
          optionLabel={(project) => (
            <span className="d-flex justify-content-between gap-3">
              <span>
                <strong>{project.project_id}</strong>
                {project.names?.length ? ` · ${project.names.join(', ')}` : ''}
                {project.cities?.length ? (
                  <span className="text-muted"> ({project.cities.join(', ')})</span>
                ) : null}
              </span>
              <span className="text-muted small text-nowrap">{project.accounts?.join(', ')}</span>
            </span>
          )}
          search={searchProjects}
          fromText={projectNumbersIn}
          placeholder={t('staff_requests_projects_placeholder')}
          emptyLabel={t('staff_requests_projects_none')}
          invalid={Boolean(decisionError)}
          testId="staff-requests-decision-projects"
        />
        {decisionError && (
          <div className="invalid-feedback d-block" data-testid="staff-requests-decision-error">
            {decisionError}
          </div>
        )}
        <Form.Text muted>
          {request.project
            ? t('staff_requests_projects_stated', {
                project: request.project,
              })
            : t('staff_requests_projects_hint')}
        </Form.Text>
        {/* Numbers in what the requester wrote - one click each. */}
        {projectNumbersIn(request.project || '')
          .filter((suggestion) => !projects.some((project) => project.project_id === suggestion.project_id))
          .map((suggestion) => (
            <button
              key={suggestion.project_id}
              type="button"
              className="btn btn-sm btn-outline-secondary rounded-pill me-1 mt-1 py-0"
              onClick={() => form.setProjects((current) => [...current, suggestion])}
              {...repeatedTestId('staff-requests-project-suggestion', suggestion.project_id)}
            >
              + {suggestion.project_id}
            </button>
          ))}
      </Form.Group>
      <Form.Group className="mb-3">
        <Form.Label>{t('staff_requests_accounts')}</Form.Label>
        <BadgePicker<AccountChoice>
          selected={form.accounts}
          onChange={form.pickAccounts}
          keyOf={(account) => account.id}
          badgeLabel={(account) => account.name}
          optionLabel={(account) => account.name}
          search={form.searchAccounts}
          delay={0}
          placeholder={t('staff_requests_accounts_placeholder')}
          emptyLabel={t('staff_requests_accounts_none')}
          testId="staff-requests-decision-accounts"
        />
        <Form.Text muted>{t('staff_requests_accounts_hint')}</Form.Text>
      </Form.Group>
    </>
  );
};

/** The mail to the requester: its language and a note. */
const DecisionMessage = ({ form, approve }: { form: DecisionState; approve: boolean }) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Group className="mb-3">
        <Form.Label>{t('staff_requests_language')}</Form.Label>
        <Form.Select
          value={form.language}
          onChange={(event) => form.setLanguage(languageCode(event.target.value) ?? 'de')}
          data-testid="staff-requests-decision-language"
        >
          {LANGUAGES.map((option) => (
            <option key={option.code} value={option.code}>
              {option.name}
            </option>
          ))}
        </Form.Select>
        <Form.Text muted>
          {approve
            ? t('staff_requests_language_hint_approve')
            : t('staff_requests_language_hint_reject')}
        </Form.Text>
      </Form.Group>
      <Form.Group>
        <Form.Label>{t('staff_requests_note')}</Form.Label>
        <Form.Control
          as="textarea"
          rows={2}
          value={form.note}
          onChange={(event) => form.setNote(event.target.value)}
          data-testid="staff-requests-decision-note"
        />
        <Form.Text muted>{t('staff_requests_note_hint')}</Form.Text>
      </Form.Group>
    </>
  );
};

/**
 * Approve or reject a request: the projects and accounts (approval), the
 * mail language and a note for the requester.
 */
export const DecisionModal = ({ form }: { form: DecisionState }) => {
  const { t } = useTranslation();
  const { decision } = form;
  const approve = decision?.action === 'approve';
  const actionLabel = approve ? t('staff_requests_approve') : t('staff_requests_reject');
  return (
    <Modal show={decision != null} onHide={form.close} centered data-testid="staff-requests-decision">
      <Modal.Header closeButton>
        <Modal.Title>{actionLabel}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>
          {t(approve ? 'staff_requests_approve_text' : 'staff_requests_reject_text', {
            name: `${decision?.request.first_name || ''} ${decision?.request.last_name || ''}`.trim(),
            email: decision?.request.email || '',
          })}
        </p>
        {approve && decision && <ApprovalGrants form={form} request={decision.request} />}
        <DecisionMessage form={form} approve={approve} />
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={form.close} data-testid="staff-requests-decision-cancel">
          {t('staff_cancel')}
        </Button>
        <Button
          variant={approve ? 'success' : 'danger'}
          disabled={form.busy}
          onClick={form.submitDecision}
          data-testid="staff-requests-decision-submit"
        >
          {actionLabel}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};
