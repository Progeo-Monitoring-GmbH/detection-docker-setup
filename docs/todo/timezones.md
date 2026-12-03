# Time zones: USE_TZ = False and what it means

Status: 2026-11-29. Settings: `USE_TZ = False`, `TIME_ZONE = "Europe/Berlin"` ([progeo/settings.py](../../progeo/settings.py)). Since today the test suite runs with the same values ([progeo/tests/settings.py](../../progeo/tests/settings.py), pinned by `test_deployment_settings`). Before, it ran with `USE_TZ = True` and Istanbul. That hid two crashes on the live servers, both fixed: `timezone.localtime()` in the staff QR export and `localtime()` in `manage.py transfer_tokens --list`.

This page is the analysis. Nothing here switches `USE_TZ`: that is a product decision.

## Summary

- **The columns are `timestamptz`, not `timestamp`.** Django creates every `DateTimeField` on PostgreSQL as `timestamp with time zone`, with or without `USE_TZ`. Checked on 2026-11-29: all 155 datetime columns in `unit_tests`, 136 in `deutschebahn` and 145 in project database `2063` are `timestamp with time zone`. None is `timestamp without time zone`. With `USE_TZ = False` Django sets the connection's `TimeZone` to `TIME_ZONE`, so PostgreSQL reads every naive value Python writes as Berlin time and stores the real instant. On the way back it converts to Berlin and Python gets a naive value again.
- So the database already holds instants. Switching to `USE_TZ = True` needs **no column rewrite** and no `ALTER COLUMN ... TYPE timestamptz` in the ~1000 project databases. The work is in Python, the API and the frontend (option O2 below).
- **Three main risks** today:
  1. **The doubled autumn hour is ambiguous and loses information.** PostgreSQL reads every naive 02:xx on the last Sunday of October as winter time, so the summer-time pass of that hour is stored one hour late. Receive times repeat or run backwards. Only the `pk` still gives the order. The legacy import's duplicate check (`project_id` + device time) can drop a real measurement that is exactly one hour after another one.
  2. **API times have no offset.** The API sends naive Berlin wall-clock strings (`PRETTY_DATE_FORMAT` and naive ISO). The browser reads them as its own local time. A user outside Germany sees Berlin times labelled as local and wrong "x minutes ago" values. Locations abroad exist (`location_language_abroad`).
  3. **The `USE_TZ = True` branches are barely tested.** 16 branch points in 12 modules handle the aware case that production never takes. With branch coverage, the full suite runs the aware arm of exactly one of them (inventory in section 6). They decay without anyone noticing, and they are what a later switch would rely on.
- **Recommendation:** O1 now: keep `USE_TZ = False`, guard the few places where DST matters, keep the aware branches but bundle them into one helper. Plan O2 as a later, separate project. It is much cheaper than first assumed because of `timestamptz`.

## 1. How a time gets into the database

| Layer | Clock / zone | Evidence |
| --- | --- | --- |
| Python in every Django process (gunicorn/daphne, celery, `manage.py`) | Berlin. Django sets `os.environ["TZ"] = TIME_ZONE` and calls `time.tzset()` (Linux). `datetime.now()` and `timezone.now()` are the same naive Berlin time. | Checked in `progeo-backend`: container clock `15:07 UTC`, Python `16:07`, `time.tzname = ('CET', 'CEST')`. `/usr/share/zoneinfo/Europe/Berlin` exists in the Alpine image. |
| Container OS (`progeo-backend`) | UTC | `date` in the container |
| crond | Berlin, as a POSIX rule (`TZ="CET-1CEST,M3.5.0,M10.5.0/3"`, [supervisord.conf](../../docker/backend/supervisord.conf)) | Crontab times are local: 23:53 daily, 03:00 staging import |
| Cron job shell scripts | UTC (`unset TZ`): only their own `date` log lines | [cronjobs/*.sh](../../docker/backend/cronjobs/) |
| PostgreSQL container | `TZ: 'Europe/Berlin'` (docker-compose), `SHOW timezone` = `Europe/Berlin` | Django sets the session zone anyway |
| PostgreSQL session | `TIME_ZONE` (`BaseDatabaseWrapper.timezone_name` with `USE_TZ = False`) | Naive parameters are read as Berlin time |
| Windows development machine | Windows' local zone (no `tzset`) | Same as Berlin on the team's machines |

Consequence for **backups and staging**: `pg_dump` writes `timestamptz` values with their offset (`2026-03-01 10:00:00+01`). A restore keeps the instant, whatever zone the target uses. Live and staging also share `TIME_ZONE` and `USE_TZ` (same settings file), so the staging import is safe. The data-transfer endpoint (`DataTransferViewSet`, staff cloning) is the exception: it exports naive ISO strings and the target reads them in its own `TIME_ZONE`. That only stays right while both servers use the same zone.

The README used to say that the backup file names are UTC. Only the cron job's own log lines are. `dbbackup` stamps the dumps with `datetime.now()` inside Django, so in Berlin time. The README is corrected.

## 2. Time sources

| Source | Where | Value | Zone | In Python |
| --- | --- | --- | --- | --- |
| Server receive time | `RootModel.set_last_fetched` / `set_last_updated` ([models/base.py](../../progeo/v1/models/base.py)): `last_fetched` of measurements, alarms, devices | `timezone.now()` | Berlin | naive |
| Legacy GPRS device time `m_date` | `executor._legacy_measurement_datetime` ([executor.py](../../progeo/v1/legacy/executor.py)), stored as `ProgeoMeasurement.last_updated` | Unix epoch seconds → `datetime.fromtimestamp()` (process zone) | Berlin (assumes the controller's epoch is real UTC epoch) | naive (`USE_TZ` branch: aware) |
| Legacy GPRS script (`gprs.py`) | `prepare(..., int(time.time()))` | epoch | none | int |
| Old server's receive time in `gprs<project>.txt` | `legacy_files._received` | `"%d.%m.%Y %H:%M"` | Berlin (old server's wall clock) | naive (`USE_TZ` branch: aware) |
| `parse_sample_timestamp` (executor) | only used by tests | several text formats | current zone | always aware |
| M5 devices ([m5_device.py](../../progeo/helper/m5_device.py)) | no device time; the server stamps | `timezone.now()` | Berlin | naive |
| Device inputs ([device_inputs.py](../../progeo/helper/device_inputs.py)) | no time; newest measurement by `-pk` | – | – | – |
| Data transfer ([data_transfer_viewset.py](../../progeo/v1/viewsets/data_transfer_viewset.py)) | staff export/import of rows | `isoformat()` of the stored value | Berlin, no offset | naive |
| manuSensor / Werk API ([werk/common.py](../../progeo/werk/common.py) `timestamp`) | request field | ISO 8601 **with** zone (422 without) | sender's zone, converted to Berlin | naive (`USE_TZ` branch: aware) |
| Open-Meteo rain ([weather.py](../../progeo/helper/weather.py)) | hourly list, requested with `timezone=Europe/Berlin` | local hours | Berlin | naive (`USE_TZ` branch: aware) |
| Airtable | only written (Werk production dates as Berlin dates, [fertigung.md](../specs/fertigung.md)); no time is read | – | – | – |
| Modbus ([modbus_tcp.py](../../progeo/helper/modbus_tcp.py)) | no time in the data; the GLT test message carries `int(time.time())` | epoch | none | int |
| Browser activity events ([activity.py](../../progeo/helper/activity.py)) | epoch milliseconds | UTC → `make_naive` | Berlin | naive (`USE_TZ` branch) |
| Browser query parameters | `?from=`/`?to=` (alarms, heatmap, measurements), `know_since` | ISO; the frontend sends UTC with `Z` | aware | `locations_viewset._db_datetime` converts. Alarms and `know_since` pass the aware value to PostgreSQL, which compares instants correctly |
| Files | mtimes (`fromtimestamp`), dump names, report names | local | Berlin | naive |

**Output:** DRF formats datetimes with `PRETTY_DATE_FORMAT` (`%d.%m.%Y, %H:%M`) or, where a serializer sets `format=None`, as ISO without an offset. Exceptions that add the offset on purpose: `notification_timeline.iso`, `database_usage`, `readiness_qa` (UTC), the Werk API.

### `datetime.now()` vs `timezone.now()`

19 calls of `datetime.now()` were reviewed; there is no `utcnow()` left. In a Django process both return the same naive Berlin time today, so none of them is a bug. Each remaining call now has a comment that says why:

- File and folder names, report texts, console reports, the test mail (`storage_utils`, `threshold_fine_tune`, `alarm_threshold_report`, `audit_accounts`, `location_report`, `legacy_fetch`, `test_mail`, `v1/helper.pretty_now`): local wall clock on purpose. With `USE_TZ = True`, `timezone.now()` would turn them into UTC.
- Backups (`backup_transfer.transfer_backups`, `transfer_backups --dry-run`): compared with the times in the dump names, which `dbbackup` writes with `datetime.now()`. An aware "now" would raise `TypeError`.
- Log viewer `modified_at` (`consumer.py`, `log_files_helper.py`): naive local like the file mtimes next to them.
- The screen review fetch state (`screen_review_fetch._set_state`) goes to the API and now uses `timezone.now()`.

## 3. Daylight saving time, concretely

PostgreSQL behaviour, checked on the `progeo-database` container (session zone `Europe/Berlin`) and pinned by tests in [test_measurement_history.py](../../progeo/tests/test_measurement_history.py):

```text
'2026-10-25 02:30'::timestamp::timestamptz  -> 01:30 UTC   (ambiguous: read as winter time, CET)
'2026-03-29 02:30'::timestamp::timestamptz  -> 03:30+02    (does not exist: read as winter time, comes back as 03:30)
```

### Autumn (last Sunday of October, 03:00 CEST → 02:00 CET)

- `timezone.now()` runs through 02:00–02:59 twice. Every naive time of that hour is stored as CET, so the measurements of the first pass (summer time) are stored **one hour late**. The real instant cannot be recovered afterwards, not even by a later switch to `USE_TZ = True`.
- Two measurements can carry the same time, and a 02:50 (summer) sorts after a 02:10 (winter) that came 20 minutes later. The project sorts the newest measurement by `-pk` (one identity sequence per database, chronological). That stays correct. `test_the_doubled_autumn_hour_is_ordered_by_pk_not_by_receive_time` protects it.
- Places that sort by time: `transfer_tokens --list` (`-last_fetched, -id`: the token list, harmless) and the measurement list of the charts (`locations_viewset`, `-last_fetched, -id`, then reversed). The chart shows a zig-zag for that hour. Harmless.
- **Legacy duplicate check** (`save_legacy_measurement_dedup`, `project_id` + `last_updated` from `m_date`): two transmissions exactly one hour apart inside the doubled hour (02:30 CEST and 02:30 CET, typical for hourly controllers) get the same naive `last_updated`. The catch-up import treats the second one as a duplicate and drops it. That is at most one measurement per device and year, and only on the import path (the live ingestion stores both). Fixing it needs instants in the comparison, so it belongs to O2.
- Python arithmetic on naive times counts the wall clock: `now - last_seen` comes out one hour **short** for spans that include the switch. Thresholds fire one hour late (offline detection, `ALARM_NOTIFY_MAX_AGE_HOURS`, `NOTIFY_ALARM_STAGE_HOURS`, `NOTIFY_ONLINE_STABLE_HOURS`, `NOTIFY_REOPEN_HOURS`). Nothing gets lost.

### Spring (last Sunday of March, 02:00 CET → 03:00 CEST)

- `timezone.now()` never produces 02:xx: a gap, no data problem. Times parsed from text (device payloads, imports, user input) can fall into the gap. PostgreSQL then reads them as winter time and they come back one hour later (`test_a_time_in_the_spring_gap_comes_back_an_hour_later`).
- Naive arithmetic across the switch comes out one hour **long**. `detect_offline_devices` (hourly at :50, [notification_cases.detect_offline](../../progeo/helper/notification_cases.py)) compares `now - last_seen` with `max(2 × data_interval + 10 min, NOTIFY_OFFLINE_AFTER_HOURS = 6 h)`. In the hours after 03:00, a device that really was silent for 5–6 hours (or `threshold − 1 h` for longer intervals) is taken as offline one hour early. That opens a case at night that the next measurement resolves. A mail only goes out if the case is still open at the window start (09:00, `NOTIFY_WINDOW_START_HOUR`), and by then the real silence has passed the threshold anyway for the 6 h default. Low risk, no change made.
- A cutoff computed in Python that lands in the gap (`timezone.now() - timedelta(hours=2)` at 04:30 = 02:30) is read by PostgreSQL as 03:30. The query window is one hour shorter, for at most an hour after the switch.
- `ALARM_NOTIFY_MAX_AGE_HOURS` (6 h, [notifications.py](../../progeo/helper/notifications.py)): an alarm that is 5–6 h old counts as too old to notify. Alarms are notified minutes after they trigger, so this does not matter in practice.

### Schedules and external data

- Celery beat runs with `timezone="Europe/Berlin"` ([celery.py](../../progeo/celery.py)). Only `sync-werk-users-nightly` (02:15, Werk only, idempotent) lies in the changing hour. `ensure-measurement-partitions-monthly` runs at 02:30 on the 1st, never a switch day. Crontab: every 5/30 min, 23:53, 03:00. Nothing important falls between 02:00 and 03:00.
- Open-Meteo returns local hours: in autumn 02:00 appears twice, in spring it is missing. One rain hour per year may be counted twice or not at all.

## 4. Yearly partitions

[project_db_partitions.py](../../progeo/helper/project_db_partitions.py) partitions `progeo_progeomeasurement` by `RANGE (last_fetched)` with the bounds `'<year>-01-01 00:00:00 Europe/Berlin'`. The column is `timestamptz`, so the bound is an instant: midnight in Berlin (`FOR VALUES FROM ('2026-01-01 00:00:00+01') TO ('2027-01-01 00:00:00+01')` in database `2063`).

A measurement at 31.12. 23:30 Berlin (22:30 UTC) is written naive as 23:30, read as Berlin, and lands in the old year: correct, and covered by `test_measurements_land_in_their_years_partition` ([test_project_dbs.py](../../progeo/tests/test_project_dbs.py), 23:00 Berlin = 22:00 UTC). The year boundary is never in a DST switch. The `__year` lookups (`last_fetched__year=year` in the device and location viewsets) also compute Berlin years, because the session zone is Berlin. So they match the partitions and prune correctly. The bounds would stay right after a switch to `USE_TZ = True` too, because they name their zone explicitly.

## 5. Frontend

- The frontend no longer uses `luxon` (its one use, an unused `DATE_HUGE` i18n formatter, was removed); dates go through `Date`/`Intl` only.
- Times are parsed in [alarmUtils.parseTimestamp](../../frontend/src/main/alarmUtils.ts): the pretty format `dd.mm.yyyy, HH:MM` goes into `new Date(y, m, d, h, min)`, everything else into `Date.parse`. Both read a string without an offset as the **browser's** local time. [dateFormat.ts](../../frontend/src/main/dateFormat.ts) formats in the browser's zone.
- A browser in Berlin therefore shows the right wall clock. In another zone (staff travelling, customers abroad: `location_language_abroad`) the times are labelled as local but are Berlin times. Relative values ("x minutes ago", time windows against `Date.now()`) are then off by the zone difference.
- The same mismatch existed on the server: `login_warmup._parse` read the naive `measurement-range` times as UTC, while the browser reads them as Berlin time. The warm-up loaded a heatmap window shifted by one or two hours. It now reads them as Berlin time (`test_naive_times_are_berlin_time_like_in_the_browser`).

## 6. Inventory of the `USE_TZ` branches

There are two kinds of zone-dependent code in production (`progeo/`, without tests and migrations). Together they cover about 30 modules.

**A. Branches that read `settings.USE_TZ`: 16 branch points in 12 modules.** The aware arm only runs when a test switches `USE_TZ` on. "Tested?" comes from a full suite run with branch coverage (`pytest --cov=progeo --cov-branch`) on 2026-11-29. "No" means the arm never ran.

| Module:line | Branch | Aware arm (`USE_TZ = True`) tested? |
| --- | --- | --- |
| `helper/activity.py:161` | browser event time: make naive unless `USE_TZ` | no |
| `helper/legacy_files.py:97` | old server's receive time | no |
| `helper/notification_cases.py:77` | `window_start_on` (mail window start) | no |
| `helper/notification_cases.py:98` | `_parse`: naive → Berlin-aware | no |
| `helper/notification_cases.py:100` | `_parse`: aware → naive (**the production arm**) | no, never ran at all |
| `helper/project_db_partitions.py:136` | current year for the partitions | no (only the `False` regression test) |
| `helper/report_utils.py:20` | `day_bounds` of the alarm reports | no |
| `helper/screen_review.py:179` | run creation time | no |
| `helper/weather.py:43` | Open-Meteo hour | no, the line never ran in either mode |
| `management/commands/catch_up_legacy_files.py:23` | stored receive time | no |
| `management/commands/catch_up_legacy_files.py:118` | `--since` | no |
| `v1/legacy/executor.py:170` | legacy `m_date` | **yes** (`test_device_legacy_query`, both modes) |
| `v1/viewsets/locations_viewset.py:380` | `_db_datetime` (query parameters) | no |
| `v1/viewsets/locations_viewset.py:3305` | `TruncDay` with Berlin zone | no, the line never ran in either mode |
| `v1/viewsets/staff_admin_viewset.py:792` | QR export date (today's crash fix) | no |
| `werk/common.py:122` | manuSensor request timestamp | no |

**Result: 1 of 16 aware arms runs in the suite.** Two lines never run in any mode, and the production arm of `notification_cases._parse` (aware input such as `2026-…+01:00` from a stored payload) is not tested either. The only tests that switch `USE_TZ` on are `test_device_legacy_query`, `test_database_usage` (`status_of`, category B) and `test_demo_view` (weather; it does not reach `weather._local`).

The migration `0051_progeorainevent` has a branch of its own. It is history and stays.

**B. Awareness checks without reading the setting: 13 more modules**, plus `cleanup_alarms` and `alarm_viewset`, which no longer need one (see below). `lageplan_export` and `migration_status` use the process clock (`time.localtime`) and are not zone-sensitive. These use `is_aware`/`is_naive` and work in both modes. In production the aware arm only runs for values that really are aware (UTC from the browser, `datetime.now(UTC)`). Examples: `database_usage._aware`, `json_encoder`, `notification_cases.local`, `notification_timeline.iso`, `project_db_copy`, `readiness_qa`, `screen_review`, `demo_account`, `transfer_tokens`, `device_viewset` (resistance list), `device_provisioning_mixin` (`know_since`), `werk/common.as_aware`, `werk/production_overview`, `login_warmup`, `backup_viewset` (strips the zone), `v1/helper.datetime_from_filename`/`convert_backup_date_to_timestamp`, `executor.parse_sample_timestamp`.

Never executed by the suite (neither arm): `json_encoder.py:36` (aware datetimes in the JSON encoder), `device_viewset.py:849-852` (resistance list: naive/aware normalisation), `transfer_tokens.py:87` (aware arm), `notification_timeline.py:40` (aware arm), `v1/helper.py` `datetime_from_filename` and `convert_backup_date_to_timestamp` (`dbclean` only). `device_viewset.py:849-852` could raise in a mixed case that the suite does not reproduce. Every other check in this category ran in at least the naive arm.

Two crashes of the same kind as today's were still in category B and are fixed: an **aware stand-in for a missing time** (`datetime.min.replace(tzinfo=UTC)`) in a sort key next to naive database times. It hit `GET /v1/alarm/active/` (500) and `manage.py cleanup_alarms` (the database was skipped) as soon as an alarm had neither `triggered_at` nor `last_fetched`. Both now sort without a datetime stand-in. Tests: `test_active_lists_an_alarm_without_any_time_last` and [test_cleanup_alarms_command.py](../../progeo/tests/test_cleanup_alarms_command.py).

### Should the `USE_TZ = True` branches go?

**Recommendation: not now. Bundle them instead.**

- Each branch is a one-liner that writes down exactly what a switch to O2 needs (naive local in, aware out). Removing them saves little code and brings back the crash class of today (aware vs naive) the day someone flips the setting.
- Untested branches do rot, though. So collapse the 16 branch points into one small helper, e.g. `progeo/helper/clock.py`, with `db_time(naive_local)`, `local(value)` and `local_date()`. That leaves one `if settings.USE_TZ` in production. One parametrised test (`USE_TZ` False/True) then covers all of them, cheaply and for good.
- Remove the aware arms only if the product decides O1 for good. Do it in one sweep together with the helper; `test_deployment_settings` already keeps the suite on the production value.
- Until then, every new time-handling function gets the pattern of [werk/tests/test_server_time.py](../../progeo/werk/tests/test_server_time.py): a test with the servers' settings.

## 7. Options

### O1: keep `USE_TZ = False` (recommended now)

- **Work:** small. Document (this page); keep `-pk` as the order of measurements; keep the aware branches bundled (section 6). Optionally, compare instants instead of naive times at the few DST spots: offline detection via `timezone.make_aware` with `is_dst` resolution, or simply accept ±1 h once a year.
- **Remaining risk:** the doubled autumn hour stays lossy (risk 1). Foreign-zone browsers stay wrong (risk 2). Mitigation without O2: add the offset in the API output (`DateTimeField` that emits `value.replace(tzinfo=Berlin).isoformat()`, the way `notification_timeline.iso` already does), so the browser can convert. That is a frontend-compatible change, because `Date.parse` understands offsets. `PRETTY_DATE_FORMAT` strings would need to become ISO first.

### O2: `USE_TZ = True`, UTC in Python and API

- **Database: no migration.** The columns are already `timestamptz` with correct instants (except the summer-time pass of past autumn hours, which nothing can fix). `ALTER COLUMN ... TYPE timestamptz` is not needed. The session zone becomes UTC unless `DATABASES[...]["TIME_ZONE"]` is set.
- **Python:** every naive value that meets a database value breaks (`TypeError`) or is read as UTC: `datetime.now()` stamps that are compared with database values, `datetime.combine(...)` day boundaries (`report_utils.day_bounds`, `notification_cases.window_start_on` already branch), `strptime` of local texts (legacy files, Open-Meteo, dump names), `fromtimestamp` without `tz`. The 16 branch points of section 6 are the known places. Category B is mostly ready.
- **Raw SQL that depends on the session zone** changes meaning when the session becomes UTC: `EXTRACT(hour FROM triggered_at)` in [report_utils.py](../../progeo/helper/report_utils.py) (alarm reports by hour), `extract(year ...) AT TIME ZONE %s` in `project_db_copy`/`project_db_move` (already explicit), `TruncDate`/`TruncDay` (Django adds the current zone with `USE_TZ`, so they are fine).
- **API and frontend:** DRF then emits ISO with offset or `Z`. `PRETTY_DATE_FORMAT` must not be used for machine-readable fields any more. The frontend already parses ISO with offsets (`Date.parse`). The pretty-format branch of `parseTimestamp` would read UTC wall clock as local time and must go.
- **Schedules:** Celery beat keeps `timezone="Europe/Berlin"`. Cron is unaffected. The notification window (`in_window`) already converts to Berlin.
- **Exports, reports, mails:** every `strftime` on a database value would print UTC. All of them need `timezone.localtime()` first (mail templates, PDF/XLSX exports, `pretty_date`, `notification_cases.fmt` already does it).
- **Effort:** medium to large, mostly a review of ~180 `timezone.now()` uses in 58 modules plus the string formatting. **Risk:** medium. The data is safe, the risk lies in crashes and in times shifted by one or two hours in the UI and in exports. Roll out on staging first, with the suite in both modes for a while.
- **Gain:** correct instants for new data (no lossy autumn hour), correct display in every browser zone, comparisons without DST skew.

### Decision help

| | O1 keep | O2 switch |
| --- | --- | --- |
| Database migration | none | none (`timestamptz` already) |
| Code changes | small | review of ~60 modules, API format, frontend parser |
| Autumn hour | lossy, once a year | correct |
| Users outside Berlin | wrong times | correct |
| Risk of the change | low | medium (crashes / shifted times until all spots are found) |

Recommendation: **O1 now** with the helper from section 6 and, if users abroad matter, the API offset (O1 mitigation). Do **O2** as its own project once there is time for a staging phase. It no longer needs a data migration.

## Open points

- Whether the legacy controllers' `m_date` is a real UTC epoch or "local time as epoch" cannot be seen in the code. If it is local, every `last_updated` of legacy devices is off by one or two hours. Check against a known transmission.
- The supervisord comment ("run on UTC like the rest of the backend: naive local times must not shift") is misleading: the Python processes run on Berlin time (`tzset` by Django). Only the shell lines are UTC.
- `executor.parse_sample_timestamp` and `v1/helper.datetime_from_filename` are not used in production (dead code, a matter for the dead-code cleanup).
