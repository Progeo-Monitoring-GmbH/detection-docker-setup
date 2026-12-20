import React from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { WebSocketProvider } from './components/ws/websocketContext';
import { routeRule } from './main/access';
import { PORTAL_NAV_ITEMS } from './main/portalNav';
import RequireAccess from './main/RequireAccess';

// Every page below the layouts goes through its rule in APP_ROUTE_ACCESS
// (access.ts; access.spec.ts checks no route is left out). `path` must be
// the route's own.
const guard = (path, element) => (
  <RequireAccess rule={routeRule(path)}>{element}</RequireAccess>
);

// The old tab-based detail/ route is replaced by status - redirect any
// stray bookmarks/links there.
const RedirectToStatus = () => {
  const { projectId, id } = useParams();
  return <Navigate to={projectId ? `/project/${projectId}/status` : `/location/${id}/status`} replace />;
};

// Old links with the account id the API path used to carry
// (/backup/1/overview/?project=...) - the query string comes along.
const DropAccountSegment = ({ to }) => {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
};

const AppLayout = React.lazy(() => import('./main/AppLayout.tsx'));
const LoginForm = React.lazy(() => import('./components/auth/LoginForm'));
const DemoLogin = React.lazy(() => import('./main/DemoLogin.tsx'));
const MagicLinkRequest = React.lazy(
  () => import('./main/MagicLinkRequest.tsx'),
);
const MagicLinkLogin = React.lazy(() => import('./main/MagicLinkLogin.tsx'));
const QrLogin = React.lazy(() => import('./main/QrLogin.tsx'));
const ModuleQrLogin = React.lazy(
  () => import('./main/manusensor/ModuleQrLogin.tsx'),
);
const PatternLogin = React.lazy(() => import('./main/PatternLogin.tsx'));
const QrScanLogin = React.lazy(() => import('./main/QrScanLogin.tsx'));
const NotificationLinkPage = React.lazy(
  () => import('./main/NotificationLinkPage.tsx'),
);
const MigrationSetup = React.lazy(() => import('./main/MigrationSetup.tsx'));
const InviteSetup = React.lazy(() => import('./main/InviteSetup.tsx'));
const PasswordResetRequest = React.lazy(
  () => import('./main/PasswordResetRequest.tsx'),
);
const PasswordResetConfirm = React.lazy(
  () => import('./main/PasswordResetConfirm.tsx'),
);
const TwoFactorSetupRequired = React.lazy(
  () => import('./main/TwoFactorSetupRequired.tsx'),
);
const RequestAccess = React.lazy(() => import('./main/RequestAccess.tsx'));
const VerifyAccess = React.lazy(() => import('./main/VerifyAccess.tsx'));
const PendingReview = React.lazy(() => import('./main/PendingReview.tsx'));
const PendingGate = React.lazy(() => import('./main/PendingGate.tsx'));
const DemoView = React.lazy(() => import('./main/DemoView.tsx'));
const PrivacyPolicyPage = React.lazy(
  () => import('./main/PrivacyPolicyPage.tsx'),
);
const ControllerQrCodePrintView = React.lazy(
  () => import('./main/ControllerQrCodePrintView.tsx'),
);
const BackupView = React.lazy(() => import('./main/BackupView'));
const DeveloperView = React.lazy(() => import('./main/DeveloperView.tsx'));
const WsDebugView = React.lazy(() => import('./main/WsDebugView'));
const DockerStatusView = React.lazy(() => import('./main/DockerStatusView'));
const DeviceListView = React.lazy(() => import('./main/DeviceListView'));
const LocationsOverview = React.lazy(() => import('./main/LocationsOverview'));
const AlarmReportView = React.lazy(() => import('./main/AlarmReportView.tsx'));

const LocationPortalLayout = React.lazy(
  () => import('./main/LocationPortalLayout.tsx'),
);
const GuardedPortalPage = React.lazy(
  () => import('./main/GuardedPortalPage.tsx'),
);
const LocationStatusTab = React.lazy(
  () => import('./main/LocationStatusTab.tsx'),
);
const LocationObjektTab = React.lazy(
  () => import('./main/LocationObjektTab.tsx'),
);
const LocationAnalyseTabRoute = React.lazy(
  () => import('./main/LocationAnalyseTab.tsx'),
);
const LocationAnkopplungTab = React.lazy(
  () => import('./main/LocationAnkopplungTab.tsx'),
);
const LocationNotificationsTabRoute = React.lazy(
  () => import('./main/LocationNotificationsTab.tsx'),
);
const LocationInterfaceTab = React.lazy(
  () => import('./main/LocationInterfaceTab.tsx'),
);
const LocationRechteTab = React.lazy(
  () => import('./main/LocationRechteTab.tsx'),
);
const LocationEinstellungenTab = React.lazy(
  () => import('./main/LocationEinstellungenTab.tsx'),
);

// One content component per PORTAL_NAV_ITEMS key - kept next to the routes
// that mount them (portalNav.ts stays framework-agnostic: labels/icons/
// permissions/segments only).
const PORTAL_NAV_COMPONENTS = {
  status: LocationStatusTab,
  objekt: LocationObjektTab,
  analyse: LocationAnalyseTabRoute,
  ankopplung: LocationAnkopplungTab,
  benach: LocationNotificationsTabRoute,
  rechte: LocationRechteTab,
  einstell: LocationEinstellungenTab,
};
const DeviceSettingsRedirect = React.lazy(
  () => import('./main/DeviceSettingsRedirect.tsx'),
);
const AdminPanel = React.lazy(() => import('./main/AdminPanel.tsx'));
const StaffAdmin = React.lazy(() => import('./main/StaffAdmin.tsx'));
const DatabaseUsageView = React.lazy(
  () => import('./main/staff/DatabaseUsageView.tsx'),
);
const DraginoSensorsView = React.lazy(
  () => import('./main/staff/DraginoSensorsView.tsx'),
);
const UserActivityView = React.lazy(
  () => import('./main/staff/UserActivityView.tsx'),
);
const EscalationsView = React.lazy(() => import('./main/EscalationsView.tsx'));
const ThresholdFineTuneView = React.lazy(
  () => import('./main/staff/ThresholdFineTuneView.tsx'),
);
const FactorySensorsView = React.lazy(
  () => import('./main/staff/FactorySensorsView.tsx'),
);
const MeasuringModulesView = React.lazy(
  () => import('./main/staff/MeasuringModulesView.tsx'),
);
const ManuSensorView = React.lazy(
  () => import('./main/manusensor/ManuSensorView.tsx'),
);
const ManuSensorProductionView = React.lazy(
  () => import('./main/manusensor/production/ProductionView.tsx'),
);
const ProductionView = React.lazy(
  () => import('./main/staff/ProductionView.tsx'),
);
const MeasureEventsView = React.lazy(
  () => import('./main/staff/MeasureEventsView.tsx'),
);
const FlasherAssignmentsView = React.lazy(
  () => import('./main/staff/FlasherAssignmentsView.tsx'),
);
// The password manager: its cryptography is only loaded with these pages.
const VaultView = React.lazy(() => import('./main/vault/VaultView.tsx'));
const VaultAdminView = React.lazy(
  () => import('./main/vault/VaultAdminView.tsx'),
);
const ScreenReviewView = React.lazy(
  () => import('./main/ScreenReviewView.tsx'),
);
const LandingPage = React.lazy(() => import('./main/LandingPage.tsx'));
const LageplanWizardView = React.lazy(
  () => import('./main/LageplanWizardView.tsx'),
);
const LocationsMapView = React.lazy(
  () => import('./main/LocationsMapView.jsx'),
);
const LegacyImportView = React.lazy(
  () => import('./main/LegacyImportView.tsx'),
);
const LocationChecklistView = React.lazy(
  () => import('./main/LocationChecklistView.tsx'),
);
const DeviceStatisticsView = React.lazy(
  () => import('./main/DeviceStatisticsView.tsx'),
);
const LocationVerwaltungView = React.lazy(
  () => import('./main/LocationVerwaltungView.tsx'),
);
const LocationAnlegenView = React.lazy(
  () => import('./main/LocationAnlegenView.tsx'),
);

const CoreRoutes = () => {
  return (
    <Routes>
      <Route path={`/login`} element={<LoginForm />} />
      {/* One-time login link from a mail; redeemed on click, not on load. */}
      <Route path="/login/link" element={<MagicLinkRequest />} />
      <Route path="/login/link/:token" element={<MagicLinkLogin />} />
      {/* The login QR code of Mein Konto / the staff export (#<token>): logs in at once. */}
      <Route path="/login/qr/" element={<QrLogin />} />
      {/* The QR code on a measuring module (#<token>): logs in, reserves the module (/manusensor/). */}
      <Route path="/manusensor/qr/" element={<ModuleQrLogin />} />
      {/* Scan one of those QR codes with the camera (login page, touch devices). */}
      <Route path="/login/scan" element={<QrScanLogin />} />
      {/* Login by drawing a pattern - where PATTERN_LOGIN_ENABLED is set. */}
      <Route path="/login/pattern" element={<PatternLogin />} />
      {/* Acknowledge / unsubscribe links of notification mails - no login. */}
      <Route path="/notification/:token" element={<NotificationLinkPage />} />
      {/* Migration info mail: set the first password, then signed in. */}
      <Route path="/account/setup/:token" element={<MigrationSetup />} />
      {/* Invitation: set the password first - only that signs in. */}
      <Route path="/account/invite/:token" element={<InviteSetup />} />
      {/* Password reset by mail link + 2FA code; set on click, not on load. */}
      <Route path="/forgot-password" element={<PasswordResetRequest />} />
      <Route path="/password/reset/:token" element={<PasswordResetConfirm />} />
      {/* Staff who have to set up 2FA first see only this (PendingGate). */}
      <Route path="/account/two-factor" element={<TwoFactorSetupRequired />} />
      {/* Access request: form -> mail confirmation -> staff review. */}
      <Route path="/access/request" element={<RequestAccess />} />
      <Route path="/access/verify/:token" element={<VerifyAccess />} />
      <Route path="/access/review" element={<PendingReview />} />
      {/* Public demo: the link token logs in the read-only "demo" user. */}
      <Route path="/demo/login/:token" element={<DemoLogin />} />
      <Route path="/demo/" element={<DemoView />} />
      <Route path="/demo/location/:id" element={<DemoView />} />
      {/* Public - must stay reachable without login (GDPR information duty). */}
      <Route path="/privacy" element={<PrivacyPolicyPage />} />
      {/* Print sheet - deliberately outside the layouts (no sidebar). */}
      <Route
        path="/setup/controller/qrcodes/"
        element={<ControllerQrCodePrintView />}
      />
      <Route
        path="/setup/:account/controller/qrcodes/"
        element={<DropAccountSegment to="/setup/controller/qrcodes/" />}
      />

      {/* Users awaiting the review of their access request see only /access/review. */}
      <Route element={<PendingGate />}>
        {/* Object/location monitoring portal - its own mockup-driven sidebar. */}
        <Route element={<LocationPortalLayout />}>
          <Route
            path="/location/overview/"
            element={guard('/location/overview/', <LocationsOverview />)}
          />
          {/* By project number (its main location) and by pk (any location -
            a main one is forwarded to its number, LocationPortalLayout). */}
          {PORTAL_NAV_ITEMS.map((item) => (
            <Route
              key={item.key}
              path={`/project/:projectId/${item.segment}`}
              element={
                <GuardedPortalPage item={item}>
                  {React.createElement(PORTAL_NAV_COMPONENTS[item.key])}
                </GuardedPortalPage>
              }
            />
          ))}
          {PORTAL_NAV_ITEMS.map((item) => (
            <Route
              key={`pk-${item.key}`}
              path={`/location/:id/${item.segment}`}
              element={
                <GuardedPortalPage item={item}>
                  {React.createElement(PORTAL_NAV_COMPONENTS[item.key])}
                </GuardedPortalPage>
              }
            />
          ))}
          <Route
            path="/project/:projectId/detail/"
            element={<RedirectToStatus />}
          />
          <Route path="/location/:id/detail/" element={<RedirectToStatus />} />
        </Route>

        {/* Everything else - the general-purpose sidebar (ported 1:1 from the
          retired Navbar.jsx's item list). */}
        <Route element={<AppLayout />}>
          {/* Developer tools (sidebar: Tools > Developer), one tab each. */}
          <Route
            path="/developer"
            element={guard('/developer', <DeveloperView />)}
          >
            <Route index element={<Navigate to="docker/" replace />} />
            <Route path="docker/" element={<DockerStatusView />} />
            <Route path="legacy-import/" element={<LegacyImportView />} />
            <Route
              path="ws-debug/"
              element={
                <WebSocketProvider url="/ws/commands/list">
                  <WsDebugView />
                </WebSocketProvider>
              }
            />
          </Route>
          {/* Their former standalone paths. */}
          <Route
            path="/docker/"
            element={<Navigate to="/developer/docker/" replace />}
          />
          <Route
            path="/legacy/import/"
            element={<Navigate to="/developer/legacy-import/" replace />}
          />
          <Route
            path="/ws-debug"
            element={<Navigate to="/developer/ws-debug/" replace />}
          />
          <Route path="/dev" element={<Navigate to="/developer/" replace />} />
          <Route
            path="/device/overview"
            element={guard('/device/overview', <DeviceListView />)}
          />
          <Route
            path="/alarms/report/"
            element={guard('/alarms/report/', <AlarmReportView />)}
          />
          {/* Retired: device config moved to /project/:projectId/settings. */}
          <Route
            path="/device/:id/update/"
            element={guard('/device/:id/update/', <DeviceSettingsRedirect />)}
          />
          {/* Retired: the device setup is part of the device overview. */}
          <Route
            path="/device/provision/"
            element={<Navigate to="/device/overview" replace />}
          />
          <Route
            path="/device/statistics/"
            element={guard('/device/statistics/', <DeviceStatisticsView />)}
          />
          <Route
            path="/checklist/location/"
            element={guard('/checklist/location/', <LocationChecklistView />)}
          />
          {/* The panel opens its own log-stream socket (admin/useLogStream). */}
          <Route
            path="/admin/panel/"
            element={guard('/admin/panel/', <AdminPanel />)}
          />
          <Route path="/staff/" element={guard('/staff/', <StaffAdmin />)} />
          {/* Staff insights: how the project databases and the portal are used. */}
          <Route
            path="/insights/databases/"
            element={guard('/insights/databases/', <DatabaseUsageView />)}
          />
          <Route
            path="/insights/activity/"
            element={guard('/insights/activity/', <UserActivityView />)}
          />
          {/* The Dragino NB-IoT sensors of all projects and the unassigned IMEIs. */}
          <Route
            path="/staff/dragino/"
            element={guard('/staff/dragino/', <DraginoSensorsView />)}
          />
          {/* System-wide SMTP/Modbus/SMS/messenger config - not per location. */}
          <Route
            path="/interface/"
            element={guard('/interface/', <LocationInterfaceTab />)}
          />
          <Route
            path="/escalations/"
            element={guard('/escalations/', <EscalationsView />)}
          />
          <Route
            path="/escalations/:id"
            element={guard('/escalations/:id', <EscalationsView />)}
          />
          <Route
            path="/staff/thresholds/"
            element={guard('/staff/thresholds/', <ThresholdFineTuneView />)}
          />
          {/* dm sensors: factory values (R_Werk) and the manuSensor site measurements. */}
          <Route
            path="/staff/sensors/"
            element={guard('/staff/sensors/', <FactorySensorsView />)}
          />
          {/* The measuring modules: their inventory and QR codes. */}
          <Route
            path="/staff/messmodule/"
            element={guard('/staff/messmodule/', <MeasuringModulesView />)}
          />
          {/* The manuSensor app's Kontrollmessung in the browser (Web Bluetooth). */}
          <Route
            path="/manusensor/"
            element={guard('/manusensor/', <ManuSensorView />)}
          />
          {/* The manuSensor app's Produktion: the production record dm, sheet by sheet (factory accounts). */}
          <Route
            path="/manusensor/produktion/"
            element={guard('/manusensor/produktion/', <ManuSensorProductionView />)}
          />
          {/* The production record dm: progress, bad values, QS check, rolls. */}
          <Route
            path="/staff/production/"
            element={guard('/staff/production/', <ProductionView />)}
          />
          {/* Disturbance / leak events of the measurement series, rated by staff. */}
          <Route
            path="/staff/measure-events/"
            element={guard('/staff/measure-events/', <MeasureEventsView />)}
          />
          {/* LUA Flasher app: assign device profiles and routers to single users. */}
          <Route
            path="/staff/flasher/"
            element={guard('/staff/flasher/', <FlasherAssignmentsView />)}
          />
          {/* The password manager (zero knowledge: everything is encrypted in the browser). */}
          <Route path="/vault/" element={guard('/vault/', <VaultView />)} />
          <Route
            path="/vault/admin/"
            element={guard('/vault/admin/', <VaultAdminView />)}
          />
          <Route
            path="/review/screens/"
            element={guard('/review/screens/', <ScreenReviewView />)}
          />
          <Route
            path="/backup/overview/"
            element={guard('/backup/overview/', <BackupView />)}
          />
          <Route
            path="/backup/:account/overview/"
            element={<DropAccountSegment to="/backup/overview/" />}
          />
          <Route
            path="/site-plan/wizard/"
            element={guard('/site-plan/wizard/', <LageplanWizardView />)}
          />
          <Route path="/map/" element={guard('/map/', <LocationsMapView />)} />
          <Route
            path="/management/"
            element={guard('/management/', <LocationVerwaltungView />)}
          />
          <Route
            path="/create/"
            element={guard('/create/', <LocationAnlegenView />)}
          />
          <Route path="*" element={guard('*', <LandingPage />)} />
        </Route>
      </Route>
    </Routes>
  );
};
export default CoreRoutes;
