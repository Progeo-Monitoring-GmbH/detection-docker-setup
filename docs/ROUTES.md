# Frontend routes

This document lists the client-side routes declared by `frontend/src/CoreRoutes.jsx`.
These are browser URLs served by the frontend, not backend API endpoints. Dynamic
segments such as `:id`, `:account` and `:token` are path parameters.

## Authentication and public pages

These pages need no sign-in. Pages behind a one-time token never use the token on load: link scanners in mail systems open every link in a mail, so the action always waits for a button click. Every page in the shared sign-in frame has a DE/EN switch; mails triggered from these pages go out in the language chosen there, and a language chosen on the login page is saved to the profile after the sign-in.

| Route | Purpose |
| --- | --- |
| `/login` | Sign-in page. Supports a `forward` query parameter so the user can be returned to the page they originally requested. If `forward` is the chat login (`/auth/oidc/authorize/…`), the user name from its `login_hint` is filled in; one-time QR tokens (`progeo-qr:…`) are ignored there. |
| `/login/link` | Request a one-time sign-in link by e-mail. The answer never reveals whether the address exists. With the chat login as `forward`, the browser remembers it (localStorage, 9 minutes) for the link. |
| `/login/pattern` | Sign-in by drawing a pattern on a 3x3 grid (at least 6 points) - no e-mail address is asked. Only where `PATTERN_LOGIN_ENABLED=1` is set (`.env`); the sign-in page then links to it. Keeps the `forward` query parameter. Users set their pattern in "Mein Konto". |
| `/login/link/:token` | Target of a sign-in link from a mail. "Sign in now" redeems the token; users with 2FA enter their code as a second step. Requested on the way into the chat app and opened in the same browser in time, it goes back to the chat login; else the portal opens. |
| `/login/qr/#<token>` | The login QR code of Mein Konto and of the staff export (`/staff/`, superusers): a phone's camera opens it and the user is logged in at once (`POST /api/auth-support/qr-login/` swaps the token for a JWT pair), then the portal opens - or the page in `forward`, which `/login/scan` hands on. The token is the user's DRF token, in the fragment (never sent to the server, so never in a log). Reusable until revoked in Mein Konto; only a QR code's token logs in this way. |
| `/manusensor/qr/#<token>` | The QR code on a measuring module (the token in the fragment - never sent to the server, so never in a log): logs its account in (staff, superusers and 2FA accounts can't have one) and opens `/manusensor/?modul=<ID>` with the module reserved for them. Redeemed on load - the code is a reusable sticker; staff revoke lost ones on `/staff/messmodule/`. |
| `/login/scan` | Scan a login QR code with the device's camera (rear camera; the browser's `BarcodeDetector`, else jsQR). Linked on the sign-in page of touch devices (`pointer: coarse`) with camera access (https only). A `/login/qr/#<token>` or `/manusensor/qr/#<token>` code goes on to that page, which redeems it; other codes are ignored with a note. Keeps the `forward` query parameter. |
| `/forgot-password` | Request a password reset. Only users with 2FA get a reset link; the others get a mail explaining how to get in. |
| `/password/reset/:token` | Target of a password reset link: the 2FA code plus the new password. |
| `/access/request` | Public form to request portal access (name, company, e-mail, phone, project, message) with double opt-in. |
| `/access/verify/:token` | Target of the confirmation mail of an access request: confirms the e-mail address and sets the password. The request then waits for the staff review. |
| `/account/setup/:token` | Target of the one-time migration info mail ([docs/migration_invites.md](migration_invites.md)). Loading only checks the token. The user of the old platform then chooses a password (plus the 2FA code if they have 2FA) and is signed in right away. Invalid or expired links point to the login link request. |
| `/account/invite/:token` | Target of an invitation mail (a new address invited to an object, see [docs/location_access.md](location_access.md)). Loading only checks the token. The invited user sets a password first; only that redeems the link and signs them in. |
| `/notification/:token` | Target of the acknowledge and unsubscribe links in notification mails (`?action=acknowledge` or `?action=unsubscribe`, see [docs/notifications.md](notifications.md)). It shows what the link is about. The button then acknowledges the alarm (an offline case is only noted, its reminders go on) or unsubscribes the address from this kind of notification for the object. No sign-in: the token is the key. Invalid or expired links say so. |
| `/demo/login/:token` | Demo entry link. Exchanges the demo LimitedToken for a JWT of the read-only `demo` user and redirects to `/demo/` (or `?forward=`, used when an expired demo session logs in again). Print the link with `python manage.py demo_account`. |
| `/demo/` | Opens the first demo location in the regular portal (`/location/:id/status`). The demo user sees the normal layout (sidebar, top bar with a Demo badge, profile, language) for the demo account's smartex® dm, smartex® is and LoRaWAN locations; every write is refused by `DemoReadOnlyMiddleware`. For checking the customer roles there are also loginable, equally read-only demo users per role (`python manage.py demo_role_users`, sign-in on `/login`). |
| `/demo/location/:id` | Older demo links: redirects to `/location/:id/status`. |
| `/privacy` | Public privacy policy page, in German or English (follows the portal language; DE/EN switch on the page). The German version is legally binding; the English one says so. |
| `/setup/controller/qrcodes/` | Controller QR-code print sheet. Rendered outside the application sidebar layouts. The old `/setup/:account/controller/qrcodes/` redirects here. |

## Restricted sessions

A signed-in user whose token carries a restriction sees only one page (`PendingGate`). The backend refuses everything else.

| Route | Purpose |
| --- | --- |
| `/access/review` | Users whose access request still waits for the staff review (JWT claim `is_pending`). Polls the request status and offers the read-only demo meanwhile. |
| `/account/two-factor` | Staff who must set up 2FA first (JWT claim `two_factor_setup_required`). Confirming the setup issues tokens without the claim. |

## Location monitoring portal

These routes use the location portal layout, which loads the location identified by `:id` and displays its sidebar. Portal sections check the relevant module permission; a user without access sees an access-denied message.

Every portal tab exists twice (`frontend/src/main/portalNav.ts`): `/location/:id/<tab>` by the location's pk, and `/project/:projectId/<tab>` by its project number (the project's main location). A main location opened by pk is forwarded to its project-number URL. `/project/:projectId/detail/` and `/location/:id/detail/` redirect to the status tab.

| Route | Purpose |
| --- | --- |
| `/location/overview/` | Overview of locations (objects); the main home page for accounts with the locations module. The search and filters sit in the header of the object list; a click anywhere on a row (except its star) opens the object's status page. Columns: number, name with address, product, state (Online = a measurement within 24 h, Offline, No data), alarms ("2/3 active") and the last measurement; 25 rows per page. The sidebar's "Objektverwaltung" link leads here only for users with more than one location. |
| `/location/:id/status` | Location status dashboard, including status indicators and suspected issues. The time series plots values as a multiple of their threshold (dotted line at 1,00x, explained in the legend) over a two-row time axis (times of day, then the days); at least one sensor always stays plotted. |
| `/location/:id/object` | Location/object information and details: master data, contacts (customer contact "Objektmanager"), number of measuring units and the location map. "Online seit" is how long ago the first measurement came in ("Nie" without any). Saving a changed address looks the position up again, so the map marker follows (see [docs/location_access.md](location_access.md)). Staff can also reload the GPS position from the address although one is set (`/v1/location/:id/geocode/` with `force`) and type latitude/longitude in by hand. |
| `/location/:id/analysis` | Measurement analysis for the location, with the CSV/PDF report export. Staff only for now (staff or superuser plus `module_measurements_enabled`): customer roles and "Show as normal user" see neither the nav item nor the page. |
| `/location/:id/coupling` | Geologger locations only (project type geologger): the coupling checks of the electrodes (`couplingRuns.ts`). Needs `module_measurements_enabled`. |
| `/location/:id/notifications` | Notification timeline of the location (mails, SMS, messenger messages, alarms) and its recipients. Staff can send a test notification. A click on an event opens `/location/:id/status?at=<ISO time>` (Status → Heatmap at that time). A banner on top offers staff the ProGeo Chat (opens the chat setup dialog) until they dismiss it or use the chat for their notifications. |
| `/location/:id/permissions` | Everyone with access to the location and how they are notified. Customer admins and staff add people by email address ("Nutzer hinzufügen"): an existing account gets access at once and a notification mail, a new address an invitation with a one-time sign-in link. Customer viewers can't add anyone, but everyone sets their own notification channel and type; ProGeo staff are listed for staff only. See [docs/location_access.md](location_access.md). |
| `/location/:id/settings` | Configure location settings, including thresholds and system settings, and the location's language: invitations to new users of the location go out in it (their account starts with it). |
| `/location/:id/detail/` | Retired tab-based location URL; redirects to `/location/:id/status`. |

Mein Konto (user profile) is a drawer opened from the top bar on every page, not a route. The top bar shows the user's first and last name (the login name only when both are empty), and logging out asks for confirmation; the privacy policy link opens in a new tab. The drawer holds the contact data (mobile number with the country code dropdown, stored as E.164) and the language, and buttons for: requesting access to another object (a form mailed to the ProGeo staff, `POST /v1/user/request-access/`), changing the password, setting up two-factor authentication (a dialog with the current-password step) and deleting the own account (a confirmation dialog with the password, `POST /v1/user/delete-account/`; not the demo user, not the last superuser). Staff also get a button to the chat setup dialog with the login QR code for Element X (see [docker/matrix/README.md](../docker/matrix/README.md)).

## Devices, measurements, and alarms

These routes use the general application layout.

| Route | Purpose |
| --- | --- |
| `/device/overview` | Devices of one location picked with the location picker (`?location=<pk>`, via `/v1/status/location_devices/`): KPIs (online, ping for staff, new hash pattern), type and hash breakdowns, device table with identification, for staff the MUXes of the newest measurement (`mux_found` / `mux_faults` of the controller: addresses found, MUXes not found, unexpected addresses, missing channels; the column shows only if a device reports them) and permitted device actions. Also the device setup (staff or `module_devices_provision`): "Gerät hinzufügen" provisions a new controller for the picked location (`DeviceProvisionPanel`), and each device's "Test-Messungen" follows its test measurements. "Mit Airtable abgleichen" is on the location overview and the `/management/` page. Below the list, loaded only once the list (and the staff ping) is shown: the measure timeline (`MeasureTimeline`, `/v1/status/location_measure_timeline/`) - a row per device, each measurement a bar ending at its receive time and lasting sensors / 16 × 3 s; measurements of different devices that overlap (they disturb each other) are red and listed (a click zooms there). 7 days first; 30/90 days or a year load on backwards in 30-day chunks, the timeline updating with each. |
| `/device/provision/` | Retired: the device setup is part of `/device/overview`; redirects there. |
| `/device/statistics/` | Staff-only device/location statistics (`module_devices_enabled`): totals, devices by type, by chip_id, measured in the last 24 h, missing Lageplan, dead devices and unused/dead locations without a Lageplan. |
| `/device/:id/update/` | Retired device-configuration URL; looks up the device and redirects to its location settings, or to `/device/overview/` if it has no location or cannot be resolved. |
| `/alarms/report/` | Alarm report, with time-based report browsing. |

The former `/alarms/`, `/location/:id/alarms` and `/location(s)/:id/heatplot` pages are gone: alarms and the heatmap are on the status tab of each location. These URLs now fall through to the landing page.

## Administration and operational tools

| Route | Purpose |
| --- | --- |
| `/admin/panel/` | Administrative panel with a live log stream. |
| `/staff/` | Staff administration: users (with a coloured box per account a user is a member of; the legend above the table names the colours and filters by account on a click), access requests, sending (test modes, circuit breaker, sent messages, suppressed addresses) and **notifications**. The notifications card shows every location's notification case (offline / alarm) with its phase, stage, protocol and the actions mute / release / close (see [docs/notifications.md](notifications.md)). Customer admins (permission `module_customer_admin_enabled`, formerly "mini admin"; no staff flag) see only the users table: the customers of their own account(s); they create users in their account and grant the permissions they hold - never the customer admin permission, which only staff grant. No passwords, deleting, second factor or impersonation. |
| `/insights/databases/` | Staff insights: size and usage of the project databases. |
| `/insights/activity/` | Staff insights: usage analysis of normal users (with their consent), plus **chat and sign-in links**: Matrix chat accounts (on the server, connected, active, chat as messenger) and one-time links used in the last 24 h / 7 days / 30 days by kind (sign-in, invitation, password reset, chat QR code). |
| `/interface/` | System-wide interface configuration (`module_interface_enabled`), independent of any location: SMTP, Modbus, SMS and the Signal / WhatsApp / Matrix messenger gateways. Each card checks its own `module_interface_*` permission. On a node server (`PROGEO_CONFIG_IS_NODE_SERVER`) staff also get the **Root server** card: registering the node with its root and "Sync now" ([specs/node_sync.md](specs/node_sync.md)). |
| `/escalations/` | Escalations of all projects (staff only): list filtered by open/closed. Superusers open an escalation with "Create Escalation" in the project portal, where they also see whether the project is in escalation. Unanswered notification cases open one automatically. |
| `/escalations/:id` | One escalation with its protocol (comments and changes); staff comment, change the status, assign it to a staff user and close it. |
| `/backup/overview/` | View and manage the backups. Staff only (the backend refuses everyone else), whatever module permissions a customer holds. The old `/backup/:account/overview/` redirects here (query string kept). |
| `/developer/` | Developer tools, one tab each; opens `docker/`. |
| `/developer/docker/` | View Docker container status. |
| `/developer/legacy-import/` | Import legacy data. |
| `/developer/ws-debug/` | Inspect WebSocket connection and messages. |
| `/docker/`, `/legacy/import/`, `/ws-debug`, `/dev` | Former standalone paths; redirect to their `/developer/…` tab (`/dev` to `/developer/`). |
| `/staff/thresholds/` | Threshold fine-tuning (`module_admin_thresholds`): the findings of `fine_tune_thresholds`, to pick and apply alarm thresholds. |
| `/staff/sensors/` | Staff: the dm sensors' factory values (R_Werk) and the manuSensor site measurements; create sensors one by one, from a pasted CSV or from Airtable. The measuring modules are on `/staff/messmodule/`. |
| `/staff/messmodule/` | Staff: the measuring modules - their inventory (every module the backend heard of - by a measurement, QR code or reservation - or added by staff; name, hardware, use, notes, retire) and their QR codes: make one per module for an account, print it, revoke it. The configurations of the display modules (ESP32S3_LCD349_Rx: networks, use) and "Modul flashen": firmware and configuration over USB (Web Serial - Chrome or Edge on a PC), each module with its own upload token; a module's dialog shows its flashes and uploads (`docs/specs/messmodul_lcd349.md`). |
| `/manusensor/` | The manuSensor app's Kontrollmessung in the browser: connect the measuring module by Bluetooth (Web Bluetooth - Chrome or Edge on Windows, macOS, Android; HTTPS; not Firefox or iOS), choose project and sensor (or lay the band's tag on the module), measure and see the verdict against R_Werk. Measurements wait in the browser (localStorage) until sent. Users with `module_manusensor_enabled`, staff always - the same endpoints and rights as the app (`/v1/werk/projekte/`, `/v1/werk/baustelle/<projekt>/...`). Several installers on one site: the connected module (or the QR code's, `?modul=`) is reserved for the user and renewed every minute; a module a colleague holds says who has it and blocks measuring until taken over. Colleagues' new measurements come as toasts (project, sensor) over `/ws/manusensor/`. |
| `/manusensor/produktion/` | The manuSensor app's Produktion in the browser - the digital production record dm (`docs/specs/fertigung.md`): the production orders (to produce / produced / all), then an order's protocol (`?auftrag=<record id>`) sheet by sheet as on the paper form - choose the measuring band and lead cable rolls, type ①②③ ("99,87k", "o" = open) or take them from the measuring module (Web Bluetooth), the Metrierung counted on from the lead roll's marking (typed values override it), roll changes, release of a complete sheet (noticeable values confirmed first), progress report every 2 minutes. Entries are kept in the browser (localStorage) until the backend has them. Same route rule as `/manusensor/`; the page asks `GET /v1/werk/ich/` and is for factory accounts only (staff, superuser or group "Werk"), as the app. Not in the browser: roll photos/label scan, NFC tags, handwriting, undo history, moving rows. |
| `/staff/production/` | Staff: the factory's dm production (figures per day, sensors with bad values or warnings and their QS check, orders, rolls). See [docs/specs/fertigung.md](specs/fertigung.md). |
| `/staff/measure-events/` | Staff: rate the detected disturbance/leak events (`?event=<id>` opens one); superusers may delete. See [docs/specs/measure_events_rating_guide.md](specs/measure_events_rating_guide.md). |
| `/staff/flasher/` | Staff: assign LUA Flasher device profiles and routers to single users. See [docs/specs/lua_flasher.md](specs/lua_flasher.md). |
| `/vault/` | Password manager (`module_vault_enabled`): set up and unlock the vault with a master password, vaults, items, sharing, own keys, own activity (where the vault is unlocked, what happened with the account). Everything is encrypted in the browser. See [docs/specs/password_manager.md](specs/password_manager.md). |
| `/vault/admin/` | Administration of the password manager (`module_vault_admin`): members of shared vaults, users' keys and sessions, the audit log and its verification - no vault name, no content. |
| `/review/screens/` | Screen review (`module_admin_screen_review`): the full-page screenshots of a build (`manage.py e2e_screenshots`) and comments on them. |
| `/site-plan/wizard/` | Wizard for creating or editing a site plan. `?location=<pk>` selects the location; an anchor opens it at a step (`#wizard-devices`, `#wizard-plans`, `#wizard-points`, `#wizard-align`, `#wizard-dm-transfer`, `#wizard-heat-limits`, `#wizard-klemmliste` - frontend/src/main/lageplanWizardAnchors.ts), as the checklist's "Beheben" links do. The optional step "dm-Transfer" reads the band ends of smartex dm sensors imported as points from the plan's orange lines (`POST /v1/status/measure_points/dm_transfer/` proposes, `.../dm_transfer/apply/` stores; progeo/helper/dm_transfer.py); before storing, the bands can be corrected on the zoomable plan - ends dragged shorter or longer, bands split, joined, drawn or removed (frontend/src/main/DmTransferEditor.tsx, dmTransferBands.ts). |
| `/checklist/location/` | Staff: "is the location ready?" - without `?location=` every location's stored score, lowest first; with it the location's checklist (helper/location_readiness.py), each failed check with a link to where it is fixed (wizard steps by anchor, Objekt/Rechte/Einstellungen tabs). "Beheben" of the Airtable check loads the project by its project number right there (`POST /v1/location/:id/readiness/airtable/`) and lists what it would change (current value -> Airtable's); only the changes the user confirms are saved (`{"accept": {field: value}}`), and none whose value Airtable changed in between. |
| `/map/` | Map view of locations. |
| `/management/` | Manage existing locations (superusers): a sortable table loaded in chunks of 200 (`admin_overview?offset=&limit=`), with the readiness score and a toggle to mark a location as purgeable (red stripes). "Berechtigungen" opens a dialog per location: pick any active customer user (filter by name or e-mail; ProGeo staff and demo users are not listed) or invite an e-mail address. A new address gets an invitation to register; an existing one gets access right away plus a notification. |
| `/create/` | Create a location and enter its related details. Only account and name are required; optional fields are marked. While typing the Objekt-Nr., `/v1/location/nr-check/` says whether it is free or names the objects already using it, and offers the next free number. A used number is a warning, not a block. |

## Fallback

| Route | Purpose |
| --- | --- |
| `*` | Any other URL renders the landing page. The landing page sends signed-in users to the locations overview when available, otherwise to an enabled module; unauthenticated users are sent to sign in. |
