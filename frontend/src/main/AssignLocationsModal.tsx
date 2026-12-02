import { useState } from 'react';
import { Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import { type SelectedLocation, selectionLabel } from './locationSelection';
import {
  AssignInviteFields,
  AssignUserPicker,
  useAssignUsers,
  type InviteFields,
} from './AssignLocationsModalParts';
import './LocationSelection.css';

/** Answer of POST /v1/location-selection/assign/ (helper/location_invites.py invite_to_locations). */
type AssignResult = {
  status: 'granted' | 'invited' | 'already' | 'staff';
  granted: number[];
  already: number[];
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** POST the assignment: to the picked user, or to the address. */
const useAssignSubmit = (onDone: () => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [saving, setSaving] = useState(false);

  const submit = (body: Record<string, unknown>) => {
    setSaving(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/location-selection/assign/',
      body,
      (response) => {
        const result = response?.data as AssignResult;
        setSaving(false);
        showSuccessBar(
          enqueueSnackbar,
          t(`selection_assign_${result?.status ?? 'granted'}`, {
            count: result?.granted?.length ?? 0,
            already: result?.already?.length ?? 0,
          }),
        );
        onDone();
      },
      (error) => {
        setSaving(false);
        showRequestError(enqueueSnackbar, t('selection_assign_failed'), error);
      },
    );
  };
  return { saving, submit };
};

/** The form: mode, the picked user or the address - valid, and its confirm. */
const useAssignForm = (
  locations: SelectedLocation[],
  submit: (body: Record<string, unknown>) => void,
) => {
  const [mode, setMode] = useState<'existing' | 'email'>('existing');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [invite, setInvite] = useState<InviteFields>({
    email: '',
    firstName: '',
    lastName: '',
  });

  const pickedId = [...picked][0];
  const valid =
    mode === 'existing' ? pickedId != null : EMAIL.test(invite.email.trim());

  const confirm = () => {
    if (!valid) {
      return;
    }
    const ids = locations.map((location) => location.id);
    submit(
      mode === 'existing'
        ? { ids, user_id: pickedId }
        : {
            ids,
            email: invite.email.trim(),
            first_name: invite.firstName.trim(),
            last_name: invite.lastName.trim(),
          },
    );
  };

  const changeInvite = (change: Partial<InviteFields>) =>
    setInvite((prev) => ({ ...prev, ...change }));

  return {
    mode,
    setMode,
    picked,
    setPicked,
    invite,
    changeInvite,
    valid,
    confirm,
  };
};

/**
 * "Assign to user" of the location overview - the Rechte tab's "Add user"
 * for several locations at once: pick someone who already has access to
 * one of them (their account's members and single-access users, never
 * ProGeo staff) or enter an address - an existing account gets access and
 * one mail listing the objects, a new one an invitation.
 */
const AssignLocationsModal = ({
  locations,
  onHide,
  onDone,
}: {
  locations: SelectedLocation[];
  onHide: () => void;
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  const users = useAssignUsers(
    locations.map((location) => location.id).join(','),
  );
  const { saving, submit } = useAssignSubmit(onDone);
  const form = useAssignForm(locations, submit);

  return (
    <Modal
      show
      onHide={onHide}
      centered
      size="lg"
      data-testid="assign-locations-modal"
    >
      <Modal.Header closeButton>
        <Modal.Title className="location-selection-title">
          {t('selection_assign_title')}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="location-selection-body">
        <div
          className="location-selection-targets"
          data-testid="assign-locations-targets"
        >
          {selectionLabel(locations, t)}
        </div>
        <SegmentedControl
          options={[
            { value: 'existing', label: t('selection_assign_existing') },
            { value: 'email', label: t('selection_assign_email') },
          ]}
          value={form.mode}
          onChange={(value) => form.setMode(value as 'existing' | 'email')}
          testId="assign-locations-mode"
        />
        {form.mode === 'existing' ? (
          <AssignUserPicker
            users={users}
            picked={form.picked}
            onPick={form.setPicked}
          />
        ) : (
          <AssignInviteFields
            fields={form.invite}
            onChange={form.changeInvite}
          />
        )}
      </Modal.Body>
      <AssignFooter
        count={locations.length}
        disabled={!form.valid || saving}
        saving={saving}
        onCancel={onHide}
        onConfirm={form.confirm}
      />
    </Modal>
  );
};

const AssignFooter = ({
  count,
  disabled,
  saving,
  onCancel,
  onConfirm,
}: {
  count: number;
  disabled: boolean;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      <button
        type="button"
        className="location-selection-cancel"
        onClick={onCancel}
      >
        {t('rechte_cancel')}
      </button>
      <button
        type="button"
        className="location-selection-confirm"
        onClick={onConfirm}
        disabled={disabled}
        data-testid="assign-locations-confirm"
      >
        {saving && <Spinner animation="border" size="sm" />}
        {t('selection_assign_confirm', { count })}
      </button>
    </Modal.Footer>
  );
};

export default AssignLocationsModal;
