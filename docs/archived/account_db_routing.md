# Account database routing

> **Archived 2026-12-03.** Phases 1-3 are done (AccountMiddleware and the `/v1/<account_id>/` segment are gone, `progeo/helper/account_db.py` decides). What is still open - removing `Account.db_name` and cleaning `DJANGO_DATABASES` - is in [../todo/account_db_name_removal.md](../todo/account_db_name_removal.md). `progeo/v1/admin.py` / `serializers.py` below are packages now (`progeo/v1/admin/accounts.py`, `progeo/v1/serializers/accounts.py`).

Status 2026-11-29. Decision: `AccountMiddleware` / `request.account`, the URL
segment `/v1/<account_id>/` and choosing a database through `Account.db_name`
go away. The `Account` model (`name`, `raw_hash`), its memberships
(`Account.users`), customer admins and their account scope, the scope "all
objects of the account", the foreign keys to `Account` and the mirroring of
`Account` into the project databases stay unchanged.

## Why

`AccountMiddleware` bound every request to `Account.objects.using("default").get(pk=1)`.
Every account points at `"default"` (local check: all accounts `db_name = "default"`,
only the two demo accounts `"demo"`). The middleware, the URL segment (no view
read `account_id`) and the `db_name` lookups therefore always resolved to
`"default"` - except for the demo, which has its own database.

## Replacement

All in `progeo/helper/account_db.py`:

| Helper | Meaning |
| --- | --- |
| `account_db(account)` | Database of an account's rows: `demo_alias()` (settings.DEMO_DATABASE) for the demo account, `"default"` for every other account and for `None`. |
| `is_demo_account(account)` | `account.raw_hash` in `DEMO_ACCOUNT_HASHES` (`"demo-account"` and the legacy `"demo-partner-account"`, which `demo_account` merges away). |
| `default_account()` | Account 1 from `"default"` - the account requests used to be bound to. Loaded on first use, cached per process, `None` while missing. |
| `database_account(db)` | The account a whole database is reported under (daily alarm report): default account for `"default"`, demo account for the demo database, else `None`. |

On top of that, unchanged:

- Project models (devices, measurements, alarms, access rows, ...): `ProjectRouter`
  and `project_dbs.location_db(location, account)` / `project_db_for(project_id)`.
  `location_db` now asks `account_db(account)` instead of `account.db_name`.
- The demo: `DemoRouter` (related lookups of demo rows stay in the demo database)
  and `demo_alias()`.
- Everything else: `"default"`.

## Inventory (before the change)

Counts are code lines outside `progeo/migrations`.

### `request.account` (30 lines in 14 files, 6 in tests)

| Group | Count | Main files | Replacement |
| --- | --- | --- | --- |
| As database (`request.account.db_name`) | 10 | `backup_viewset.py` (7), `mfs_log.py`, `progeo_model_viewset.py`, `authentication.py` (`TransferTokenAuthentication`) | `"default"` - account 1 always had `db_name = "default"` |
| As "the request's account" (resolvers, fallbacks) | 6 | `location_access.resolve_request_account(s)`, `alarm_report_viewset`, `device_viewset` (ingest), `status_viewset`, `locations_viewset` | `default_account()` (same object the middleware bound) |
| As foreign key value | 4 | `mfs_log.py` (MfSLog), `backup_viewset.py` (Backup rows, backup task), `device_provisioning_mixin.py` (LimitedToken of a new device) | `default_account()` |
| Templates | 1 | `setup_viewset.get_available_templates` (`Account.get_templates`) | `default_account().get_templates()` |
| Cache path | 1 | `setup_viewset.clear_cache` (`/v1/<pk>/*`) | `/v1/account/*`, `/v1/setup/*`, `/v1/backup/*` |
| Metrics label | 1 | `metrics._write_database_label` | constant `"default"` (label kept for the dashboards) |
| Middleware / warm-up | 4 | `middlewares.py`, `login_warmup.py` | deleted |
| Tests | 6 | `test_account_middleware.py`, `test_metrics.py`, `test_router_regressions.py`, `test_admin_overview_and_test_notification.py`, `test_location_access.py` | adjusted; `test_account_middleware.py` replaced by `test_account_db.py` |

### `.db_name` (about 150 reads outside the tests, 7 in tests)

| Group | Count | Main files | Replacement |
| --- | --- | --- | --- |
| As database in views | ~65 | `locations_viewset.py` (28), `status_viewset.py` (8), `backup_viewset.py` (8), `alarm_report_viewset.py`, `alarm_viewset.py`, `device_viewset.py`, `favorite_viewset.py`, `staff_admin_viewset.py`, `demo_viewset.py`, `location_selection_viewset.py`, `progeo_model_viewset.py` | `account_db(account)` |
| As database in helpers | ~45 | `location_access.py` (13), `location_merge.py` (10), `e2e.py` (8), `location_readiness.py` (5), `threshold_fine_tune.py` (4), `device_inventory.py`, `readiness_qa.py`, `weather.py`, `account_members.py`, `airtable_locations.py`, `user_provisioning.py`, `project_dbs.location_db`, `report_utils.py` (`filter(db_name=db)`), `middlewares.AdminGetParamMiddleware` (`?using_account=`) | `account_db(account)`; `report_utils` -> `database_account(db)` |
| Creators | 9 | `v1/creator.py` (`getattr(account, "db_name")` defaults) | `account_db(...)` |
| MfS log | 2 | `helper/mfs_log.py` | `"default"` + `default_account()` |
| Tokens | 4 | `authentication.py`, `transfer_tokens` command, `creator.create_limited_token_safe` | `account_db(...)` / `"default"` |
| Backups | 10 | `backup_viewset.py`, `tasks.create_database_backup` (`account_db` argument), `sync_backups` command, `creator.create_backup_safe` | `"default"`; the task loses its `account_db` argument; `sync_backups` lists the dumps of "default" and the project databases |
| Commands | ~45 | `audit_accounts` (14), `merge_accounts` (10), `demo_account`, `demo_role_users`, `scan_devices`, `transfer_tokens`, `fix_locations`, `create_controller_account` | `account_db(...)`; `audit_accounts` counts in `account_db(account)` and reports a stored `db_name` that disagrees with it; display output may keep `db_name` |
| Display / field | 4 | `v1/admin.py` (list_display, search_fields), `AccountSerializer` (`fields = "__all__"`), `create_controller_account` output, `demo_account` (writes the field) | unchanged for now |
| Tests and seeds | 7 reads + ~40 writes | `factories.make_account(db_name=...)`, `seed.py`, `test_demo_view.py`, `test_alarm_report_api.py`, `test_verwaltung_overview_perf.py`, `test_user_management_security.py`, `test_location_access.py` | reads replaced by `account_db(...)`; writes of the field stay (it is still a column) |

Not affected although they contain `db_name`: local variables and parameters
named `db_name` (e.g. `cad_import` job keys, serializer prefetch helpers,
`legacy/executor.py` arguments) - they carry a database alias, not the field.

### URL segment `/v1/<account_id>/`

- `progeo/v1/urls.py`: `^(?P<account_id>\d+)/` in front of the routers `account`,
  `setup` and `backup`. No view read `account_id`. Now `/v1/account/`,
  `/v1/setup/`, `/v1/backup/`.
- `progeo/v1/models.py`: the cache paths of `RootModel.get_base` /
  `save(clear_cache=True)` (`/v1/<account pk>/<model>/`) - now `/v1/<model>/`.
- Frontend: `BackupView.tsx`, `ControllerQrCodePrintView.tsx` (from the route
  parameter `:account`), the SPA routes `/backup/:account/overview/` and
  `/setup/:account/controller/qrcodes/` and their links (`LocationSidebar`,
  `LandingPage`, `usePermissions`, `DeviceConfigPanel`, `access.ts`, e2e specs).
  The route parameter existed only for the API path; the routes are now
  `/backup/overview/` and `/setup/controller/qrcodes/`, the old ones redirect.

### `AccountRouter`

`progeo/router.py`, last in `DATABASE_ROUTERS` of both settings files. It
does not read `db_name`, but it is not a no-op:

- `db_for_read` sends every non-project model without an explicit `.using()`
  (and every related lookup of a row from another database that `DemoRouter` /
  `ProjectRouter` don't claim) to `"default"` - without it Django would follow
  the instance's database.
- `db_for_write` sends unrouted writes to `"unit_tests"` while `TESTS_ACTIVE`.
- `allow_relation` returns True: rows of `"default"` can be related to rows of
  the project databases (users, accounts). Without it Django refuses relations
  across aliases.

It is kept. Its name is historical; it is the "everything else goes to default"
router.

## `DJANGO_DATABASES`

`.env.template` lists `main_db;unit_tests;dev_null`, the local `.env` /
`django.env` `default;unit_tests`. With the account routing gone no code
selects an alias from this list by account any more:

- `main_db`, `dev_null`: no code, seed or command uses them. Recommendation:
  drop them from `.env.template` (and the servers' `.env`) once the server SQL
  below shows no account pointing at them. Commands that loop over
  `DATABASES` (`sync_default`, `prepare_databases`, the daily report) then stop
  touching empty databases.
- `unit_tests`: needed by the test settings only (`progeo/tests/settings.py`
  defines it itself). On the servers it is not needed; recommendation: drop
  it there as well.

Not changed in this step.

## Server check

Run on every server before deploying:

```sql
SELECT id, name, raw_hash, db_name FROM progeo_account ORDER BY id;
```

Expected: only `default`, and `demo` for the demo accounts (`raw_hash`
`demo-account`, legacy `demo-partner-account`). Account 1 must be `default`.
Any other value means that account's rows live elsewhere and would no longer
be found - stop and move them first.

Minimal form from the task: `SELECT id, db_name FROM progeo_account ORDER BY id;`

## Later step: remove `Account.db_name`

Not done here (needs a migration, which the user creates):

1. Run the server SQL above everywhere; all values must be `default`/`demo`.
2. Remove the remaining writes and displays: `demo_account._ensure_account`
   (`db_name=db`), `creator.create_account_safe` (hash and defaults use
   `db_name`), `create_controller_account` output, `audit_accounts`,
   `merge_accounts` messages, `v1/admin.py` `AccountAdmin.list_display` /
   `search_fields`, `progeo/tests/seed.py`, `progeo/tests/factories.make_account`
   and the tests that pass `db_name=`.
3. `AccountSerializer` (`fields = "__all__"`) then drops the field from
   `/v1/account/`; check the frontend's account editor for a `db_name` input.
4. Remove the field from `Account` and run `makemigrations` (one
   `RemoveField`). The project databases mirror `Account`
   (`project_db_signals`, `project_db_copy`): the migration runs in every
   project database and the demo database too (`adv_migrate`).
5. `create_account_safe` hashes `(name, db_name)` for new accounts without an
   explicit `raw_hash` - change it to `(name,)` deliberately; existing hashes
   stay valid.

## Stop check (Phase 1)

1. *An account with a `db_name` other than `default`/demo holding real data in
   its own database is presupposed by code, seeds or commands* - **no**. No
   code, seed or command refers to `main_db` or `dev_null`. `seed.py` creates
   an account with `db_name = "unit_tests"`, which in the test settings is the
   same physical database (and connection) as `"default"`.
   `audit_accounts` / `merge_accounts` handle accounts in other databases
   generically, they don't presuppose one. The servers are checked with the
   SQL above.
2. *The demo database is chosen only via `account.db_name` and `demo_alias()`
   would redirect demo data to `default`* - **no**. The generic views did pick
   the demo database through `account.db_name` (e.g. location lists over
   `configured_accounts()`), but `account_db()` recognizes the demo account by
   its `raw_hash` and returns `demo_alias()`, so demo rows stay in the demo
   database. `demo_account` now refuses `--database` other than
   `settings.DEMO_DATABASE` (nobody used it), so the demo can't end up where the
   portal doesn't look.
3. *A migration is needed* - **no**. `Account.db_name` stays a column; no
   model changes.

Result: continue with Phases 2 and 3.

## Done (Phases 2 and 3)

- `AccountMiddleware` deleted (class, commented block, `#TODO`s) and removed
  from `MIDDLEWARE` in both settings files; `calc_runtime` stays (65 other uses).
  The unused `v1/helper.get_account_id_from_url` went with it.
- `/v1/<account_id>/` removed: `account`, `setup`, `backup` hang directly under
  `/v1/` (no API root view at `/v1/`). Old SPA links `/backup/<n>/overview/` and
  `/setup/<n>/controller/qrcodes/` redirect to the new routes.
- Every `request.account` replaced (see the inventory); every database choice
  through `Account.db_name` replaced by `account_db()` / `"default"`.
- Behaviour changes worth knowing:
  - The backup download token signs only the backup id (was `"<db>:<id>"`; tokens
    live 60 s). `tasks.create_database_backup(database, account_id, user_id)` lost
    its `account_db` argument - a task queued by the old code during the deploy
    fails once (TypeError) and has to be clicked again.
  - The write-request metric keeps its `database` label, always `"default"`.
  - `demo_account --database` only accepts `settings.DEMO_DATABASE`.
  - `audit_accounts` counts in `account_db(account)` and reports
    `stale_db_name` for accounts whose stored `db_name` disagrees (instead of
    `shared_db_name`); `merge_accounts` compares `account_db()` of both sides.
  - `sync_backups` / the daily alarm report use `account_db()` /
    `database_account()`; an account with a stale `db_name` (e.g. the tests'
    `unit_tests` account) is treated as living in `"default"`.
- `AccountRouter` kept (see above), with a docstring that says why.

### Remaining reads of `db_name` (display / field only)

- `progeo/v1/admin.py` - `AccountAdmin.list_display`, `search_fields`.
- `progeo/v1/serializers.py` - `AccountSerializer` (`fields = "__all__"`).
- `progeo/management/commands/create_controller_account.py` - output line.
- `progeo/management/commands/demo_account.py` - `_ensure_account` compares and
  writes the field (keeps it `"demo"`), the demo copy gets it too.
- `progeo/management/commands/audit_accounts.py` - `stored_db_name` in the report
  and the `stale_db_name` check.
- `progeo/v1/creator.py` - `create_account_safe` writes the field and hashes it
  into a new account's `raw_hash`.
- Tests and seeds that create accounts with `db_name=` (`factories.make_account`,
  `seed.py`, ...).
