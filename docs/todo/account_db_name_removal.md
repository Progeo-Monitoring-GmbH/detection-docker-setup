# Remove `Account.db_name` and clean up `DJANGO_DATABASES`

Open remainder of the account routing work (background:
[../archived/account_db_routing.md](../archived/account_db_routing.md)). Since phases 1-3 no code
picks a database through `Account.db_name` any more: `progeo/helper/account_db.py` returns the demo
database for the demo account and `"default"` for every other one. The column is still stored and
displayed. Checked against the code on 2026-12-03.

## 1. Server check (before anything else)

Run on every server:

```sql
SELECT id, name, raw_hash, db_name FROM progeo_account ORDER BY id;
```

Expected: only `default`, and `demo` for the demo accounts (`raw_hash` `demo-account`, legacy
`demo-partner-account`). Account 1 must be `default`. Any other value means that account's rows live
elsewhere and would no longer be found - stop and move them first.

## 2. Remove the remaining reads and writes

- `progeo/v1/admin/accounts.py` - `AccountAdmin.list_display`, `search_fields`.
- `progeo/v1/serializers/accounts.py` - `AccountSerializer` (`fields = "__all__"`) exposes the field in
  `/v1/account/`; check the frontend's account editor for a `db_name` input.
- `progeo/v1/creator.py` - `create_account_safe` writes the field and hashes `(name, db_name)` into a
  new account's `raw_hash`. Change it to `(name,)` deliberately; existing hashes stay valid.
- `progeo/management/commands/create_controller_account.py` - output line.
- `progeo/management/commands/demo_account.py` - `_ensure_account` compares and writes the field.
- `progeo/management/commands/audit_accounts.py` - `stored_db_name` in the report and the
  `stale_db_name` check.
- `merge_accounts` messages.
- Tests and seeds that pass `db_name=` (`progeo/tests/factories.make_account`, `progeo/tests/seed.py`, ...).

## 3. Migration (done by the user)

Remove the field from `Account` and create the migration (one `RemoveField`). The project databases
mirror `Account` (`project_db_signals`, `project_db_copy`), so the migration runs in every project
database and in the demo database too (`adv_migrate`).

## 4. `DJANGO_DATABASES`

`.env.template` still lists `main_db;unit_tests;dev_null`.

- `main_db`, `dev_null`: no code, seed or command uses them. Drop them from `.env.template` and the
  servers' `.env` once the server check shows no account pointing at them. Commands that loop over
  `DATABASES` (`sync_default`, `prepare_databases`, the daily report) then stop touching empty
  databases.
- `unit_tests`: only the test settings need it, and `progeo/tests/settings.py` defines it itself.
  Drop it on the servers as well.
