import os
from urllib.parse import quote

from celery import Celery
from celery.schedules import crontab
from celery.signals import setup_logging, task_postrun, task_prerun
from celery.utils.log import get_task_logger
from django.utils import timezone
from kombu.serialization import registry

from progeo import settings
from progeo.helper.basics import dlog

# ######################################################################################################################

logger = get_task_logger(__name__)

_redis_host = os.getenv("REDIS_HOST", "localhost")
_redis_port = os.getenv("REDIS_PORT", "6379")
_redis_password = os.getenv("REDIS_PASSWORD", "")
_redis_password_encoded = quote(_redis_password, safe="") if _redis_password else ""
_redis_auth = f":{_redis_password_encoded}@" if _redis_password_encoded else ""
_redis = f"redis://{_redis_auth}{_redis_host}:{_redis_port}"
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "progeo.settings")

celery_instance = Celery("progeo")
registry.enable("json")

celery_instance.conf.update(
    task_serializer="json",
    result_serializer="json",
    timezone="Europe/Berlin",
    enable_utc=True,
    broker_connection_retry_on_startup=True,
    task_store_errors_even_if_ignored=True,
    task_soft_time_limit=3600,  # 60*60s = 1h
    task_acks_on_failure_or_timeout=True,
    result_extended=True,
    # Own database: cache.clear() (FLUSHDB of the cache, database 1) would
    # drop the results of tasks still running (settings.py: Redis databases).
    result_backend=f"{_redis}/3",
    broker_url=f"{_redis}/0",
)
celery_instance.conf.beat_schedule = {
    "collect-host-storage-info-hourly": {
        "task": "progeo.tasks.collect_host_storage_info",
        "schedule": crontab(minute=0),
    },
    "check-existing-alarms-quarter-hourly": {
        "task": "progeo.tasks.check_existing_alarms",
        # Normalizes alarms whose device stopped exceeding the threshold, so
        # is_active stays truthful between the hourly evaluate runs. Off the
        # full hour and away from evaluate-measurements (:9), so the two
        # tasks that walk every project database never run at once.
        "schedule": crontab(minute="9,18,27,36,45,54"),
    },
    "generate-daily-alarm-report-daily": {
        "task": "progeo.tasks.generate_daily_alarm_report",
        # Bundles yesterday's alarms into an AlarmDailyReport shortly after
        # midnight (00:37), once all of the previous day has been evaluated.
        # Statistics only - it sends no mails.
        "schedule": crontab(hour=0, minute=37),
    },
    "detect-offline-devices-hourly": {
        "task": "progeo.tasks.detect_offline_devices",
        # Per device: still sending? Opens/updates/resolves the offline
        # NotificationCases (no mails). At :50, so the 09:00 run of
        # process-notification-cases sees what was detected overnight.
        "schedule": crontab(minute=50),
    },
    "send-migration-invites-ten-minutely": {
        "task": "progeo.tasks.send_migration_invites",
        # One-time migration campaign: a batch of info mails - only while
        # MIGRATION_INVITES_ENABLED, inside 09:00-22:00, at most
        # MIGRATION_INVITES_PER_HOUR per hour. Otherwise it does nothing.
        "schedule": crontab(minute="3-59/10"),
    },
    "import-dragino-log-ten-minutely": {
        "task": "progeo.tasks.import_dragino_log",
        # The Dragino NB-IoT packets the old receiver appended to dragino.txt
        # (helper/dragino_ingest.py) - only while DRAGINO_IMPORT_ENABLED.
        "schedule": crontab(minute="6-59/10"),
    },
    "dragino-health-report-daily": {
        "task": "progeo.tasks.dragino_health_report",
        # Low battery / silent Dragino sensors to the staff, new ones only
        # (helper/dragino_alarms.py) - morning, inside the mail window.
        "schedule": crontab(hour=9, minute=20),
    },
    "process-notification-cases-quarter-hourly": {
        "task": "progeo.tasks.process_notification_cases",
        # Sends what is due: alarm stages at any time, offline mails only
        # between NOTIFY_WINDOW_START_HOUR and _END_HOUR (09:00-22:00), spread
        # over the runs when many are due (hourly mail budget).
        "schedule": crontab(minute="0,15,30,45"),
    },
    "refresh-project-db-stats-daily": {
        "task": "progeo.tasks.refresh_project_db_stats",
        # Size + measurement count of every project database onto its locations.
        "schedule": crontab(hour=3, minute=15),
    },
    "refresh-location-readiness-daily": {
        "task": "progeo.tasks.refresh_location_readiness",
        # The checklist score of every location (/checklist/location/) - after
        # the project db stats, clear of the 03:15 run.
        "schedule": crontab(hour=3, minute=45),
    },
    "ensure-measurement-partitions-monthly": {
        "task": "progeo.tasks.ensure_measurement_partitions",
        # Current + next year's measurement partition in every project database.
        "schedule": crontab(day_of_month=1, hour=2, minute=30),
    },
    "process-bounces-ten-minutely": {
        "task": "progeo.tasks.process_bounces",
        # Reads the bounce mailbox (BOUNCE_IMAP_*) and suppresses dead
        # addresses; does nothing while mailing or the mailbox is not set up.
        "schedule": crontab(minute="2-59/10"),
    },
    "cleanup-access-requests-daily": {
        "task": "progeo.tasks.cleanup_access_requests",
        # Unconfirmed access requests expire, rejected ones are deleted (GDPR).
        "schedule": crontab(hour=4, minute=12),
    },
    "cleanup-activity-daily": {
        "task": "progeo.tasks.cleanup_activity",
        # Usage events (ProgeoActivity) older than ACTIVITY_RETENTION_DAYS
        # are deleted (GDPR) - also while the tracking is switched off.
        "schedule": crontab(hour=4, minute=24),
    },
    "cleanup-geobase-events-daily": {
        "task": "progeo.tasks.cleanup_geobase_events",
        # The GeobaseWEB endpoints' log older than GEOBASE_EVENT_RETENTION_DAYS.
        "schedule": crontab(hour=4, minute=30),
    },
    "fetch-rain-events-hourly": {
        "task": "progeo.tasks.fetch_rain_events",
        # Precipitation of the locations with rain_check_enabled (Open-Meteo)
        # -> ProgeoRainEvent; at :40, clear of the alarm runs (:05, :10, :20).
        "schedule": crontab(minute=40),
    },
    "update-heatmap-peaks-six-hourly": {
        "task": "progeo.tasks.update_heatmap_peaks",
        # The heatmap v2 maxima of the 6-hour block just over (00-06, 06-12,
        # ... local time) for every surface location's plans
        # (helper/heatmap_peak_history.py). An hour into the next block, at
        # :33 - clear of the alarm runs (:27, :36) and the rain fetch (:40).
        "schedule": crontab(hour="1,7,13,19", minute=33),
    },
    "refresh-demo-account-every-3-days": {
        "task": "progeo.tasks.refresh_demo_account",
        # The demo's measurements end at the time of the last run - regenerate
        # them before they look stale. Days 1, 4, ..., 28, 31: at most 3 days
        # apart (a month's end only makes one gap shorter).
        "schedule": crontab(day_of_month="*/3", hour=4, minute=40),
    },
    "refresh-legacy-gprs-state-hourly": {
        "task": "progeo.tasks.refresh_legacy_gprs_state",
        # Configuration and alarms of the legacy GPRS controllers for their
        # answers (v1/legacy/gprs_state.py) - read here, not per request.
        # Hourly. A run took ~90 s (one full search over ~1100 databases per
        # project without a device there); one pass for all: ~6 s. :11 right after evaluate-measurements (:10) picked up new
        # alarms, clear of the other tasks walking every project database.
        "schedule": crontab(minute=11),
    },
}
if not settings.PROGEO_CONFIG_EVALUATE_INSTANTLY:
    # With PROGEO_CONFIG_EVALUATE_INSTANTLY every measurement is evaluated when
    # it is stored (evaluate_measurement_instantly), so the batch run is skipped.
    celery_instance.conf.beat_schedule["evaluate-measurements-hourly"] = {
        "task": "progeo.tasks.evaluate_measurements",
        # Hourly at :10 - between the check-existing-alarms runs (:05, :20).
        # (It used to say minute="*/67", which only ever matches minute 0.)
        "schedule": crontab(minute=10),
    }
if settings.PROGEO_CONFIG_IS_NODE_SERVER:
    celery_instance.conf.beat_schedule["node-sync-hourly"] = {
        "task": "progeo.tasks.node_sync",
        # A node server asks its root for new project data and hands over what
        # is still waiting here (helper/node_link.py) - changes and new
        # measurements go right away, this catches up. Does nothing until the
        # node is registered. :23, clear of the alarm runs.
        "schedule": crontab(minute=23),
    }
if settings.FLASHER_ENABLED:
    celery_instance.conf.beat_schedule["check-router-firmware-weekly"] = {
        "task": "progeo.tasks.check_router_firmware",
        # New Teltonika RutOS images for the field app's routers into
        # media/firmware/routers/ (helper/router_firmware.py) - Mondays 05:20,
        # clear of the nightly tasks; the channel is signed by the release manager.
        "schedule": crontab(day_of_week="mon", hour=5, minute=20),
    }
if settings.WERK_ENABLED:
    # The Werk module's tasks (progeo/werk/tasks.py) - only with the module on.
    celery_instance.conf.beat_schedule.update({
        "push-site-measurements-hourly": {
            "task": "progeo.werk.tasks.push_pending_site_measurements",
            # manuSensor: the site measurements whose Airtable copy failed (each
            # is copied when it arrives - this only catches up).
            "schedule": crontab(minute=25),
        },
        "push-production-hourly": {
            "task": "progeo.werk.tasks.push_pending_production",
            # Production record dm: released sheets/entries whose Airtable copy
            # failed (each is copied when released - this only catches up).
            "schedule": crontab(minute=35),
        },
        "sync-werk-users-nightly": {
            "task": "progeo.werk.tasks.sync_werk_users",
            # Factory accounts from the Airtable "Ressourcen" ("Werk-App" ticked).
            "schedule": crontab(hour=2, minute=15),
        },
    })


def _without_disabled_tasks(schedule, disabled):
    """`schedule` without the entries named in CELERY_DISABLED_TASKS (schedule
    name, task name or "all")."""
    disabled = set(disabled)
    kept = {
        name: entry for name, entry in schedule.items()
        if not ({"all", name, entry["task"].rsplit(".", 1)[-1]} & disabled)
    }
    if len(kept) < len(schedule):
        dlog(f"CELERY_DISABLED_TASKS: not scheduled: {sorted(set(schedule) - set(kept))}")
    known = {"all", *schedule, *(entry["task"].rsplit(".", 1)[-1] for entry in schedule.values())}
    if disabled - known:
        dlog(f"CELERY_DISABLED_TASKS: unknown names ignored: {sorted(disabled - known)}")
    return kept


celery_instance.conf.beat_schedule = _without_disabled_tasks(
    celery_instance.conf.beat_schedule, settings.CELERY_DISABLED_TASKS
)
celery_instance.autodiscover_tasks(lambda: settings.INSTALLED_APPS)

# List to store running tasks
running_tasks = {}

#ilog("Setup Celery")

# ######################################################################################################################


@setup_logging.connect
def configure_logging(*args, **kwargs):
    import logging
    from logging.config import dictConfig

    from django.conf import settings

    from progeo.logging import SharedRotatingFileHandler, open_shared
    dictConfig(settings.LOGGING)

    # Ensure celery and progeo logs are written to file for persistence. Since the log helpers
    # (dlog/ilog/...) log on their module's "progeo.*" logger, their records land here too: the
    # level follows LOG_LEVEL, and the file is size-rotated like errors.jsonl. "progeo.tasks"
    # propagates to "progeo" - a handler of its own would write its lines twice.
    for logger_name in ['celery', 'progeo']:
        log = logging.getLogger(logger_name)
        log.setLevel(settings.LOG_LEVEL)

        # Add file handler if not already present
        if not any(isinstance(h, logging.FileHandler) for h in log.handlers):
            try:
                path = os.path.join(settings.LOG_DIR, 'celery.log')
                open_shared(path).close()  # the handler opens lazily - fail here, not on every record
                fh = SharedRotatingFileHandler(path)
                fh.setLevel(settings.LOG_LEVEL)
                formatter = logging.Formatter(
                    '[%(asctime)s] [%(name)s] [%(levelname)s] %(message)s',
                    datefmt='%Y-%m-%d %H:%M:%S'
                )
                fh.setFormatter(formatter)
                log.addHandler(fh)
            except OSError:
                pass  # Silently fail if log file is not writable


@task_prerun.connect
def task_started_handler(task_id, task, *args, **kwargs):
    from progeo.helper.project_dbs import bootstrap_project_dbs

    # Once per worker process: register the per-project databases.
    bootstrap_project_dbs()
    dlog(f"PreRun {args=} | {kwargs=}", logger=logger)
    # Also log directly to ensure we capture it
    import logging
    _log = logging.getLogger('progeo.tasks')
    _log.info(f"[CELERY PRERUN] Task {task.name} started with ID {task_id}")
    running_tasks[task_id] = {"name": task.name, "status": "running"}


@task_postrun.connect
def task_completed_handler(task_id, task, *args, **kwargs):
    from django_celery_results.models import TaskResult

    dlog(f"PostRun | {task_id=} | {args=}", logger=logger)
    # Also log directly to ensure we capture it
    import logging
    _log = logging.getLogger('progeo.tasks')
    _log.info(f"[CELERY POSTRUN] Task {task.name} completed with ID {task_id}")

    try:
        try:
            result = TaskResult.objects.get(task_id=task_id)
            dlog("TaskResult", f"result={result.result}")
        except Exception as e:  # noqa: BLE001 - task result lookup must not break postrun cleanup
            dlog(f"Could not get TaskResult: {e}", logger=logger)

        if task_id in running_tasks:
            running_tasks[task_id].update({"status": "done", "time": timezone.now().strftime("%Y-%m-%d %H:%M:%S")})
    finally:
        # Celery has no request/response cycle that closes Django connections:
        # without this, every project database a task touched stays open in its
        # prefork worker until the process dies. With ~1000 project databases
        # that is exactly how workers push PostgreSQL to max_connections.
        try:
            from progeo.helper.project_dbs import release_project_connections

            release_project_connections()
        except Exception as exc:  # noqa: BLE001 - never fail a task after it finished
            dlog(f"Could not release project DB connections: {exc!r}", logger=logger)


@celery_instance.task
def list_running_tasks():
    return running_tasks


@celery_instance.task
def debugging(cmd, *args, **kwargs):
    pass
