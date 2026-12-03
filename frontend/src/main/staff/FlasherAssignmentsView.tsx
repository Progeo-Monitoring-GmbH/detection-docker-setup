import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import type { FlasherAssignment } from './flasherAssignments';
import {
  AssignModal,
  UserAssignmentsPanel,
  UsersPanel,
} from './FlasherAssignmentsParts';
import { useFlasherAssignments } from './useFlasherAssignments';
import './StaffInsights.css';
import './FlasherAssignmentsView.css';

/**
 * /staff/flasher/ - assign device profiles and routers of the LUA Flasher
 * app to single users (docs/specs/lua_flasher.md section 5). The user's app loads
 * them on its own; a profile also outside the user's locations, a router's
 * credentials only when assigned with them. Staff only (as the endpoints).
 */
const FlasherAssignmentsView = () => {
  const { t } = useTranslation();
  const { data, busy, assign, remove } = useFlasherAssignments();
  const [userId, setUserId] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);

  const user = data?.users.find((row) => row.id === userId) ?? null;
  const rows = useMemo(
    () => (data?.assignments ?? []).filter((row) => row.user === userId),
    [data, userId],
  );
  const onRemove = useCallback(
    (row: FlasherAssignment) => remove([row.id]),
    [remove],
  );
  // Assigning a router again sets its include_credentials.
  const onCredentials = useCallback(
    (row: FlasherAssignment, value: boolean) =>
      row.serial &&
      assign({
        user: row.user,
        profiles: [],
        routers: [row.serial],
        include_credentials: value,
      }),
    [assign],
  );

  return (
    <div
      className="staff-insights fa-page"
      data-testid="page-flasher-assignments"
    >
      <PanelCard title={t('fa_title')} testId="flasher-header">
        <div className="staff-insights-subtitle">{t('fa_subtitle')}</div>
      </PanelCard>
      <UsersPanel data={data} selected={userId} onSelect={setUserId} />
      {user && (
        <UserAssignmentsPanel
          user={user}
          rows={rows}
          busy={busy}
          onAdd={() => setPicking(true)}
          onRemove={onRemove}
          onCredentials={onCredentials}
        />
      )}
      {picking && user && data && (
        <AssignModal
          user={user}
          data={data}
          busy={busy}
          onHide={() => setPicking(false)}
          onAssign={(request) => assign(request, () => setPicking(false))}
        />
      )}
    </div>
  );
};

export default FlasherAssignmentsView;
