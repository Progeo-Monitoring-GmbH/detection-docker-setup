import { Form } from 'react-bootstrap';
import { PhoneFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import type { ProfileAssignment, ProvisionPreview } from './deviceProvision';

/**
 * The new device as a profile of the LUA Flasher app: before confirming, staff
 * pick who gets it besides themselves (anyone else: a hint that it goes to their
 * app); after, whom it was given.
 */
const ProvisionProfile = ({
  preview,
  confirmed,
  loading,
  assignment,
}: {
  preview: ProvisionPreview | null;
  confirmed: boolean;
  loading: boolean;
  assignment: ProfileAssignment;
}) => {
  const { t } = useTranslation();
  const { enabled, users, assignTo, onAssignTo, profile } = assignment;
  if (!enabled || !preview) {
    return null;
  }
  if (confirmed) {
    return profile ? (
      <div
        className="provision-profile small mt-2"
        data-testid="device-provision-profile"
      >
        <PhoneFill className="me-1" />
        {t('provision_profile_stored')} <strong>{profile.name}</strong> ·{' '}
        {t('provision_profile_for')}{' '}
        <strong>{profile.assigned_to.join(', ')}</strong>
      </div>
    ) : null;
  }
  if (!users.length) {
    return (
      <div
        className="provision-profile small text-muted mt-2"
        data-testid="device-provision-profile-hint"
      >
        <PhoneFill className="me-1" />
        {t('provision_profile_hint')}
      </div>
    );
  }
  return (
    <Form.Group
      className="provision-profile mt-2"
      controlId="device-provision-assign-to"
    >
      <Form.Label className="small mb-1">
        <PhoneFill className="me-1" />
        {t('provision_profile_assign')}
      </Form.Label>
      <Form.Select
        size="sm"
        className="provision-profile-select"
        value={assignTo ?? ''}
        disabled={loading}
        onChange={(event) =>
          onAssignTo(event.target.value ? Number(event.target.value) : null)
        }
        data-testid="device-provision-assign-to"
      >
        <option value="">{t('provision_profile_only_me')}</option>
        {users.map((user) => (
          <option key={user.id} value={user.id}>
            {user.name ? `${user.name} (${user.username})` : user.username}
          </option>
        ))}
      </Form.Select>
    </Form.Group>
  );
};

export default ProvisionProfile;
