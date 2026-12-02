import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { foldSearchText } from '../components/location/locationSearch';
import { ESCALATION_URL, type Escalation, type StaffUser } from './escalations';

export type StateFilter = 'open' | 'closed' | 'all';

/** The text the list's filter field searches: title, project, object, people, status. */
export const escalationSearchText = (
  escalation: Escalation,
  statusLabel: string,
) =>
  foldSearchText(
    [
      escalation.title,
      escalation.project_id,
      escalation.location_name,
      escalation.assigned_to_name,
      escalation.created_by_name,
      statusLabel,
    ]
      .filter((part) => part != null && part !== '')
      .join('\n'),
  );

/**
 * The tab: the escalations (default) or the flow of the open notification
 * cases ("Alarmablauf") - in the URL, so a reload or a link keeps it.
 */
export const useEscalationsTab = (selectedId: number | null) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const view =
    selectedId == null && searchParams.get('view') === 'flow' ? 'flow' : 'list';
  const selectView = (next: string) => {
    if (next === 'flow') {
      navigate('/escalations/?view=flow');
    } else if (selectedId == null) {
      const params = new URLSearchParams(searchParams);
      params.delete('view');
      setSearchParams(params, { replace: true });
    }
  };
  return { view, selectView };
};

/** The staff users an escalation can be assigned to. */
export const useEscalationStaff = (isStaff: boolean) => {
  const auth = useAuth();
  const [staff, setStaff] = useState<StaffUser[]>([]);
  useEffect(() => {
    if (!isStaff) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      `${ESCALATION_URL}staff/`,
      (response) => setStaff((response?.data?.users ?? []) as StaffUser[]),
      () => setStaff([]),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff]);
  return staff;
};

/** The escalation list (by state filter), the staff users and the selected escalation. */
export const useEscalationsData = (
  isStaff: boolean,
  filter: StateFilter,
  selectedId: number | null,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [list, setList] = useState<Escalation[] | null>(null);
  const [detail, setDetail] = useState<Escalation | null>(null);

  const loadList = useCallback(() => {
    if (!isStaff) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      `${ESCALATION_URL}?state=${filter}`,
      (response) =>
        setList((response?.data?.escalations ?? []) as Escalation[]),
      (error) => {
        setList([]);
        showRequestError(enqueueSnackbar, t('escalation_load_failed'), error);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, isStaff]);

  useEffect(loadList, [loadList]);

  const staff = useEscalationStaff(isStaff);

  useEffect(() => {
    if (!isStaff || selectedId == null) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      `${ESCALATION_URL}${selectedId}/`,
      (response) =>
        setDetail((response?.data?.escalation ?? null) as Escalation | null),
      (error) =>
        showRequestError(enqueueSnackbar, t('escalation_load_failed'), error),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, isStaff]);

  // The loaded escalation, while it is the selected one.
  const shown = detail?.id === selectedId ? detail : null;

  /** A changed escalation: in the detail and in the list. */
  const changed = (escalation: Escalation) => {
    setDetail(escalation);
    loadList();
  };

  return { list, shown, changed, staff, loadList };
};
