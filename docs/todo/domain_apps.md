# Domain apps

Status 2026-11-29. Step 1 is done: `progeo/v1/models.py`, `admin.py` and
`serializers.py` are packages split by domain, still inside the one app
`progeo`. This document plans step 2 - real Django apps per domain - and the
split of `locations_viewset.py`. Nothing of step 2 is implemented.

## Step 1: packages inside the app (done)

| Package | Modules |
| --- | --- |
| `progeo/v1/models/` | `base`, `accounts`, `locations`, `devices`, `measurements`, `alarms`, `access`, `notifications`, `backups` |
| `progeo/v1/admin/` | the same domains; `base` holds `MultiDBModelAdmin`, the column mixins, `register_models` and the `SystemConfig` admin |
| `progeo/v1/serializers/` | the same domains; `base` holds `ProgeoBaseSerializer` and the file serializers |

- Django finds the app of a model through the package that contains its module
  (`apps.get_containing_app_config`): every model in `progeo/v1/models/*.py`
  still has the app label `progeo`, the same table and the same migration
  history. No migration was needed.
- Import from the package, never from a module:
  `from progeo.v1.models import ProgeoLocation`. The `__init__.py` files
  re-export everything (explicit `__all__`); the modules may still move.
- `progeo/v1/models/__init__.py` imports the modules in dependency order
  (`# isort: off`). The only cycle: `ProgeoLocation.get_connected_models`
  needs `ProgeoDevice` and `ProgeoMeasurement` at runtime, while both point at
  `ProgeoLocation` with a foreign key - `locations.py` imports them at its end.
- Every admin module adds its admins to `register_models`
  (`progeo/v1/admin/base.py`); `progeo/admin.py` registers them at startup,
  `progeo/werk/admin.py` appends the factory's.
- Deviations from the first draft of the split: `ProgeoMeasurePoint` is in
  `devices.py` (it has foreign keys to location, Lageplan and device - in
  `locations.py` it would have needed `ProgeoDevice` at class creation), and
  `Messenger` is in `accounts.py` next to `UserProfile`, which uses it at class
  creation.

## Target structure

```
progeo/                 core app "progeo": SystemConfig, ProgeoPolyModel,
                        UserModulePermissions (the module permissions),
                        settings, routers, middlewares, helpers
progeo/accounts/        Account, UserProfile, LoginLink, TwoFactorDevice,
                        MigrationInvite, AccessRequest, LimitedToken,
                        DemoSession, ProgeoActivity
progeo/locations/       ProgeoLocation, ProgeoLageplan, ProgeoQA,
                        ProgeoReadinessSnapshot, ScreenReviewNote/Mark,
                        ProgeoAccess, ProgeoAccessIndex, ProgeoFavoriteLocation
progeo/devices/         ProgeoDevice, ProgeoDeviceCommand, ProgeoNoiseProfile,
                        ProgeoSensorMapping, ProgeoMeasurePoint, DeviceSms
progeo/measurements/    ProgeoMeasurement, ProgeoRainEvent
progeo/alarms/          ProgeoAlarm, AlarmDailyReport, ProgeoEscalation,
                        ProgeoEscalationEntry
progeo/notifications/   EMail, OutboundMessage, EmailSuppression,
                        NotificationCase, NotificationCaseEvent,
                        NotificationToken, NotificationOptOut
progeo/backups/         Backup, MfSLog
progeo/werk/            exists already (the model for the others)
```

Each app gets what `progeo/werk/` has: `apps.py` (label = folder name),
`models.py`, `admin.py`, `serializers.py`, its viewsets, `tasks.py`, `tests/`,
`migrations/`. The access models go to `locations` - they are rules per
location and have no other foreign key target.

Stays in the core app, on purpose:

- `UserModulePermissions`: the module permissions are checked as
  `has_perm("progeo.module_...")` and looked up with
  `content_type__app_label="progeo"` (about 15 places). Moving the proxy would
  rename every permission.
- `ProgeoPolyModel` and `SystemConfig`: shared base and runtime configuration.

## How a model moves to another app

The factory models went this way already: `progeo/migrations/0084_move_to_werk.py`
and `progeo/werk/migrations/0001_initial.py` / `0002_rename_tables.py`. The
domain apps follow it, with one difference: the tables keep their names.

1. **Code.** The model class moves to `progeo/<app>/models.py` and gets
   `db_table = "progeo_<modelname>"` in its `Meta` - the current name. Raw SQL
   names the tables (`progeo_progeomeasurement` and its yearly partitions in
   `helper/project_db_partitions.py`, `progeo_progeolocation`,
   `ProgeoPolyModel.delete` builds `progeo_<model>` names), so renaming them is
   not worth it. `progeo/v1/models/__init__.py` re-exports the class from the
   new app for a while, so the old imports keep working.
2. **progeo migration (state only).**
   `SeparateDatabaseAndState(state_operations=[DeleteModel(...)], database_operations=[])`
   - no table changes. Foreign keys of models that stay in `progeo` and point
   at the moved model get an `AlterField` to `"<app>.<Model>"` in the same
   state operations.
3. **New app `0001_initial` (state only).** `CreateModel` with the full field
   list and `options={"db_table": "progeo_<modelname>", ...}` inside
   `SeparateDatabaseAndState(database_operations=[])`. It depends on the progeo
   migration of step 2; later progeo migrations that refer to the moved model
   depend on it. App-to-app dependencies in both directions are fine as long
   as the migration graph has no cycle.
4. **Content types.** A `RunPython` in the new app's `0002` renames the
   `django_content_type` row (`app_label` `progeo` -> `<app>`, model name
   unchanged) and the codenames of its default permissions stay valid (same
   model name). Without it Django creates a second content type and the admin
   history (`LogEntry`) and permissions of the old one are orphaned.
   `LimitedToken` is polymorphic: its rows store the content type id in
   `polymorphic_ctype_id`, so the row must be renamed, never recreated.
5. **Checks.** `makemigrations --check` is clean after the pair (the
   autodetector compares the state, which then matches the code), the test
   database is rebuilt with `recreate_test_db`, the full suite runs.

## Project databases

Every project database (about 1000, one per `project_id` with yearly
partitions), their template and the demo database hold all `progeo` tables:
only `werk` and `oauth2_provider` are default-only
(`ProjectRouter.DEFAULT_ONLY_APPS` in `progeo/router.py`). So the migrations of
the new apps must run everywhere, and the new apps must **not** go into
`DEFAULT_ONLY_APPS` - their tables already exist in the project databases.

- `prepare_databases` (at every server start, `run-server.sh`) and
  `adv_migrate` (by hand) run `migrate` only where `pending_migrations` finds
  unapplied migrations, "default" first, the rest in parallel workers
  (`PROJECT_DB_MIGRATE_WORKERS`). A state-only move costs no DDL - per database
  it is loading the graph and recording the migrations, plus the content type
  `RunPython`.
- The content type `RunPython` must run in every database
  (`schema_editor.connection.alias`, as `werk/0002` does) - each database has
  its own `django_content_type` and the mirrored rows refer to it.
- New project databases are cloned from the template (`prepare_template`) -
  it must be migrated before the next `add_project_db` / `split_project_dbs`.
- The mirrored models (`project_dbs.mirrored_models`: User, UserProfile,
  Account, `Account.users.through`, ProgeoLocation) and `project_models()` are
  copied by table and model metadata (`helper/project_db_copy.py`); with the
  table names kept they need only their imports updated.
- Dropping the empty copies of default-only tables (e.g. `OutboundMessage` in
  a project database) is a separate, later step - as `0084_move_to_werk` did
  for the factory tables.
- Roll-out: run the migrations on a copy of the production databases first
  (`prepare_databases --check` before and after), deploy one app per release.

## Order and effort

Models without incoming foreign keys from other domains first; `ProgeoLocation`
(10 incoming foreign keys), `ProgeoDevice` (5) and `Account` (5, plus the M2M
table `progeo_account_users` and the mirroring) last. Incoming foreign keys
from other apps each need an `AlterField` in that app's state.

| # | App | Incoming FKs from other domains | Special cases | Effort |
| --- | --- | --- | --- | --- |
| 1 | `backups` | none | default-only in practice | 0.5 day |
| 2 | `notifications` | none | `EMail` is a project model (`project_models()`) | 1-2 days |
| 3 | `alarms` | none | `ProgeoAlarm` is a project model; FK to the partitioned measurements without DB constraint; post_save signal `_flag_active_alarm` | 2 days |
| 4 | `accounts` (without `Account`, `LimitedToken`) | none | user-only models | 1-2 days |
| 5 | `measurements` | `ProgeoAlarm.measurement` | yearly partitions in the project databases, raw SQL on `progeo_progeomeasurement` | 2-3 days |
| 6 | `devices` | `ProgeoMeasurement.device` | sensor mapping, noise profiles, measure points (FK to Lageplan) | 3 days |
| 7 | `locations` | 8 (devices, measure points, rain events, escalations, access, mails) | mirrored model, signals in `helper/project_db_signals.py`, `readiness_qa` | 4-5 days |
| 8 | `accounts`: `Account`, `LimitedToken` | 4 (`ProgeoLocation`, `AlarmDailyReport`, `Backup`, `MfSLog`) | M2M through table, mirrored; `LimitedToken` inherits `ProgeoPolyModel` (multi-table, polymorphic) - may as well stay in the core app | 3 days |

Plus about 2 days for the roll-out over all project databases (staging copy,
timing of `adv_migrate`). Moving viewsets, serializers, admins, tasks and tests
into the apps can go along with each step; the packages of step 1 already
have the same cut.

## Splitting `locations_viewset.py`

`progeo/v1/viewsets/locations_viewset.py`: 4041 lines on 2026-11-29 (4132 on 2026-12-03, so the
line ranges below have drifted), about 25 module-level
helpers and `LocationViewSet` with about 70 actions. Proposal: the actions stay
thin (permissions, parsing the request, the response) and call service
modules in `progeo/helper/` that work on `(location, db, user, params)` and
return plain data. The URL wiring can move into mixins per group (like
`NoiseProfilesMixin` already) - routes, URL names and responses unchanged.

| Group | Actions (lines today) | Service module |
| --- | --- | --- |
| Rights (Rechte) | `access`, `access/account-member`, `access/invite`, `access/delete`, `access/user` (1111-1583, 1726-1818), helpers `_staff_user_ids`, `_may_revoke_account`, `_is_staff_admin`, `_is_customer_admin` | `helper/location_rights.py` next to `location_access.py` and `location_invites.py` |
| Lageplan | `measurepoints` (1819-1996), `update`, `update_scale`, `heat-limitations*`, `heat-sigma` (2406-2708), `_target_lageplan`, `_sensor_points_data` | `helper/lageplan_service.py` next to `lageplan_edit.py` |
| Climate and heatmap | `heatmap`, `climate`, `climate-heatmap`, `heatmap_video*` (2956-3425), the series helpers `_window_days` ... `_offline_spans` (341-516) | `helper/location_series.py` (`climate_heatmap.py` and `weighted_heatmap.py` exist) |
| Export | `export_csv`, `export_pdf` (3586-3755), `measurements/export`, `measurements/import` (1647-1725), `geo_export`, `geo_import`, `geocode` (2153-2312) | `helper/location_export.py` |
| Merge and overview | the merge counting of `min` (708-803), `map`, `flags`, `details`, `admin_overview`, `project-search`, `nr-check`, `create_object` (3756-4041) | `helper/location_overview.py`; the merge itself is in `location_merge.py` (endpoint in `location_selection_viewset.py`) |
| Measurements | `measurements`, `measurements/archive`, `measurements/clean`, `request-measurement*`, `measurement-range`, `latest-measurement`, `timeline`, `devices`, `devices/names` | `helper/location_measurements.py` |
| Readiness | `readiness*`, `purgeable`, `customer-project-nr` | existing `helper/location_readiness.py` |

Order: first the module-level helpers (pure functions, moved as they are),
then one group per change, each with its tests from
`progeo/tests/pytest_selection.py`. `status_viewset.py` (2314 lines) can
follow the same pattern afterwards.
