import { type ReactNode, useEffect, useState } from 'react';
import { Badge, Tab, Tabs } from 'react-bootstrap';
import { BellFill, PeopleFill, PersonGear } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import StaffAccessRequests from './StaffAccessRequests';
import StaffMessaging from './StaffMessaging';
import StaffNotificationCases from './StaffNotificationCases';

/* The panels of /staff/ for staff, grouped by topic into tabs. */

export type StaffTab = 'users' | 'notifications' | 'permissions';

/** The tab of the URL: ?tab=..., or the notifications for ?case=<id> (Alarmablauf links). */
export const staffTabOf = (params: URLSearchParams): StaffTab => {
  const tab = params.get('tab');
  if (tab === 'users' || tab === 'notifications' || tab === 'permissions') {
    return tab;
  }
  return params.has('case') ? 'notifications' : 'users';
};

/**
 * The open notification cases of every kind, for the badge of their tab: one
 * COUNT on loading the page (the panel itself mounts only when opened), then
 * whatever the panel's summary says - so a closed case lowers it at once.
 * A failed request shows no badge.
 */
const useOpenCaseCount = () => {
  const auth = useAuth();
  const [openCount, setOpenCount] = useState<number | null>(null);
  useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      '/v1/notification-case/open-count/',
      (result) => {
        const count = Number(result?.data?.open);
        if (Number.isFinite(count)) {
          // The panel may have answered first - its summary is as fresh.
          setOpenCount((current) => current ?? count);
        }
      },
      () => undefined,
    );
  }, [auth]);
  return { openCount, setOpenCount };
};

/**
 * "Benutzer & Zugänge": the user table and the access requests.
 * "Benachrichtigungen & Versand": the offline/alarm cases and the mail/SMS sending.
 * "Rechte vergeben" (superusers only, `permissions`): one permission, many users.
 * A tab's panels mount on its first opening (no requests before) and stay mounted;
 * the tab is kept in the URL, so a reload or a shared link opens it again.
 */
const StaffAdminTabs = ({
  users,
  permissions,
  onRequestsChanged,
}: {
  /** The user administration card. */
  users: ReactNode;
  /** "Rechte vergeben" - only given to superusers; without it the tab is missing. */
  permissions?: ReactNode;
  /** An access request was decided - the user list changed. */
  onRequestsChanged: () => void;
}) => {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = staffTabOf(searchParams);
  // ?tab=permissions without the tab (not a superuser): the users.
  const active = tab === 'permissions' && !permissions ? 'users' : tab;
  const { openCount, setOpenCount } = useOpenCaseCount();

  const select = (key: string | null) => {
    if (!key || key === active) {
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    setSearchParams(next, { replace: true });
  };

  return (
    <Tabs
      activeKey={active}
      onSelect={select}
      mountOnEnter
      className="staff-admin-tabs"
      data-testid="staff-tabs"
    >
      <Tab
        eventKey="users"
        title={
          <span data-testid="staff-tab-users">
            <PeopleFill className="me-2" />
            {t('staff_tab_users')}
          </span>
        }
      >
        {users}
        <StaffAccessRequests onChanged={onRequestsChanged} />
      </Tab>
      <Tab
        eventKey="notifications"
        title={
          <span data-testid="staff-tab-notifications">
            <BellFill className="me-2" />
            {t('staff_tab_notifications')}
            {openCount != null && openCount > 0 && (
              <Badge
                pill
                bg="danger"
                className="ms-2"
                title={t('staff_tab_open_cases', { count: openCount })}
                data-testid="staff-tab-notifications-count"
              >
                {openCount}
              </Badge>
            )}
          </span>
        }
      >
        <StaffNotificationCases onOpenCount={setOpenCount} />
        <StaffMessaging />
      </Tab>
      {permissions && (
        <Tab
          eventKey="permissions"
          title={
            <span data-testid="staff-tab-permissions">
              <PersonGear className="me-2" />
              {t('staff_tab_permissions')}
            </span>
          }
        >
          {permissions}
        </Tab>
      )}
    </Tabs>
  );
};

export default StaffAdminTabs;
