import { useCallback, useMemo, useState } from 'react';
import { Tab, Tabs } from 'react-bootstrap';
import { Images, PeopleFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import PanelCard from '../../components/ui/kit/PanelCard';
import type { FlasherAssignment } from './flasherAssignments';
import {
  AssignModal,
  UserAssignmentsPanel,
  UsersPanel,
} from './FlasherAssignmentsParts';
import FlasherPhotosPanel from './FlasherPhotosPanel';
import { useFlasherAssignments } from './useFlasherAssignments';
import './StaffInsights.css';
import './FlasherAssignmentsView.css';

export type FlasherTab = 'assignments' | 'photos';

/** The tab of the URL (?tab=photos) - the assignments by default. */
export const flasherTabOf = (params: URLSearchParams): FlasherTab =>
  params.get('tab') === 'photos' ? 'photos' : 'assignments';

/**
 * Tab "Zuweisungen": assign device profiles and routers of the LUA Flasher
 * app to single users (docs/specs/lua_flasher.md section 5). The user's app
 * loads them on its own; a profile also outside the user's locations, a
 * router's credentials only when assigned with them.
 */
const FlasherAssignmentsTab = () => {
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
    <>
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
    </>
  );
};

/**
 * /staff/flasher/ - the LUA Flasher app for staff: "Zuweisungen" (which
 * profiles and routers each user's app loads) and "Fotos" (the photos the
 * installers took, with their comments). A tab mounts on its first opening
 * (no requests before) and is kept in the URL. Staff only (as the endpoints).
 */
const FlasherAssignmentsView = () => {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = flasherTabOf(searchParams);

  const select = (key: string | null) => {
    if (!key || key === tab) {
      return;
    }
    const next = new URLSearchParams(searchParams);
    if (key === 'assignments') {
      next.delete('tab');
    } else {
      next.set('tab', key);
    }
    setSearchParams(next, { replace: true });
  };

  return (
    <div
      className="staff-insights fa-page"
      data-testid="page-flasher-assignments"
    >
      <PanelCard title={t('fa_title')} testId="flasher-header">
        <div className="staff-insights-subtitle">
          {t(tab === 'photos' ? 'fp_subtitle' : 'fa_subtitle')}
        </div>
      </PanelCard>
      <Tabs
        activeKey={tab}
        onSelect={select}
        mountOnEnter
        className="fa-tabs"
        data-testid="flasher-tabs"
      >
        <Tab
          eventKey="assignments"
          title={
            <span data-testid="flasher-tab-assignments">
              <PeopleFill className="me-2" />
              {t('fa_tab_assignments')}
            </span>
          }
        >
          <FlasherAssignmentsTab />
        </Tab>
        <Tab
          eventKey="photos"
          title={
            <span data-testid="flasher-tab-photos">
              <Images className="me-2" />
              {t('fa_tab_photos')}
            </span>
          }
        >
          <FlasherPhotosPanel />
        </Tab>
      </Tabs>
    </div>
  );
};

export default FlasherAssignmentsView;
