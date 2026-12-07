# Monitoring

Prometheus, Grafana and the exporters run as the compose profile `monitoring`.
Without that profile, nothing here is pulled or started.

| Container | Image | What it does |
|---|---|---|
| progeo-prometheus | prom/prometheus | Scrapes all targets and evaluates [alert rules](prometheus/rules/alerts.yml) |
| progeo-alertmanager | prom/alertmanager | Mails alerts to `ALERT_EMAIL` |
| progeo-grafana | grafana/grafana-oss | Dashboards in folder "Progeo"; firing alerts and silences under Alerting |
| progeo-loki | grafana/loki | Stores the lines of the backend's log files and nginx's access/error log (`LOKI_RETENTION_PERIOD`, 30d) |
| progeo-alloy | grafana/alloy | Tails `logs/backend/*.log`, `errors.jsonl` and the Docker log of `progeo-nginx` and pushes them to Loki |
| progeo-flower | mher/flower | Celery tasks and workers (from the `-E` worker events) |
| progeo-agent-report | python (alpine) | "Generate Agent-Report": the server's state as `report.json` with `PROMPT.md` for a coding agent |
| progeo-postgres-exporter | prometheuscommunity/postgres-exporter | Connections, transactions, locks, sizes, `pg_stat_statements` |
| progeo-redis-exporter | oliver006/redis_exporter | Redis health and length of the celery queue |
| progeo-cadvisor | ghcr.io/google/cadvisor | CPU, memory and restarts per container |
| progeo-node-exporter | prom/node-exporter | Host CPU, memory, disk and network |
| progeo-process-exporter | ncabatoff/process-exporter | CPU and memory of the process groups inside `progeo-backend` (api, celery worker, cron jobs) |

The backend exposes its own metrics at `/metrics` ([progeo/metrics.py](../../progeo/metrics.py)):

- request count by view, method and status
- latency histogram by view
- requests in progress
- write requests by account database, method and status
- outbound mail/SMS attempts by channel and status, plus the last attempt timestamp (shared through Redis, so Celery sends are included)
- open WebSocket connections by route
- cron job start/finish/exit/duration/last-success status (from the cron wrapper's status files)

## Setup

1. In `.env`, fill in the "Monitoring" block (see `.env.template`):
   - Add `monitoring` to `COMPOSE_PROFILES`.
   - Generate every secret with `openssl rand -hex 24`.
2. Rebuild the backend for `prometheus-client`. It reads `METRICS_TOKEN` from `.env` when the container starts.
3. Rebuild nginx so it blocks `/metrics` and proxies the UIs (step 5):
   ```bash
   docker compose build progeo-backend progeo-nginx && docker compose up -d
   ```
4. The read-only database role (`POSTGRES_MONITOR_USER`) is created by
   `progeo-monitoring-db-init` on every `docker compose up -d`. It fails, with
   the reason in its log, while `POSTGRES_MONITOR_PASSWORD` is empty:
   ```bash
   docker logs progeo-monitoring-db-init
   ```
   Then enable `pg_stat_statements` once:
   ```bash
   bash scripts/setup_monitoring_db_user.sh
   ```
   The script asks before restarting progeo-database, which takes a few seconds.
   The restart is needed only once, so that `shared_preload_libraries` takes effect.
   Until then the exporter logs `stat_statements` errors, and the query tables stay empty.
5. Open the UIs. As a Django superuser, log in on `/aadmin/` (or the portal) first. nginx then serves them on the dashboard's origin (`MONITORING_URL`):
   - Grafana: https://dashboard.progeo.com/grafana/. You are logged in as your Django user, with no second login.
   - Prometheus: https://dashboard.progeo.com/prometheus/targets. Every target should be `UP`.
   - Flower: https://dashboard.progeo.com/flower/. Flower still asks for `FLOWER_USER` / `FLOWER_PASSWORD`.

   Without a session, nginx sends you to the admin login. Staff and other users get 403.

   The UIs also still listen on `MONITORING_BIND` (default `127.0.0.1`), for an SSH tunnel:
   ```bash
   ssh -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 -L 5555:127.0.0.1:5555 <server>
   ```
   - Grafana: http://localhost:3000/grafana/. Log in with `GRAFANA_ADMIN_*`; the password applies only on the first start.
   - Prometheus: http://localhost:9090/targets. The bare http://localhost:9090/ redirects to `/prometheus/...`, which only exists behind nginx.
   - Flower: http://localhost:5555/flower/
   
   With `docker-compose.prod.yml`, add `-f docker-compose.prod.yml` to the compose commands.

## Checking it works

```bash
# All targets up?
curl -s localhost:9090/api/v1/targets | grep -o '"health":"[a-z]*"' | sort | uniq -c

# Rules valid after editing alerts.yml, then reload
docker exec progeo-prometheus promtool check rules /etc/prometheus/rules/alerts.yml
curl -X POST localhost:9090/-/reload

# Test mail: an alert that fires immediately, sent to the Alertmanager API
docker exec progeo-prometheus wget -qO- --header 'Content-Type: application/json' \
  --post-data '[{"labels":{"alertname":"TestAlert","severity":"warning"}}]' \
  http://progeo-alertmanager:9093/api/v2/alerts
```

## Security

- **`/metrics`** needs `Authorization: Bearer $METRICS_TOKEN` and answers 404 while the token is empty.
  - nginx refuses the path, but `BACKEND_PORT` may still be published without `LIMITED_ACCESS`.
  - The middleware answers `/metrics` before the `ALLOWED_HOSTS` check and `SECURE_SSL_REDIRECT`, because Prometheus calls `http://progeo-backend:8383` directly.
- **Exporters** publish no ports; only Prometheus reaches them, over `monitoring_net`.
- **Node exporter** runs in the host network, for the real network interfaces. It listens only on the gateway of `monitoring_net` (`MONITORING_GATEWAY`, bridge `br-progeo-mon`).
  - If a host firewall (ufw) blocks it, allow it: `ufw allow in on br-progeo-mon to any port 9100 proto tcp`.
- **Database:** the postgres exporter logs in as a `pg_monitor` member. That role can read statistics and sizes, but no table data.
  - `pg_stat_statements` texts are normalized (`$1`, `$2`) and contain no values.
- **UIs behind nginx** (`/grafana/`, `/prometheus/`, `/flower/`): before every request, nginx asks Django (`auth_request` to `/auth/monitoring/`, [progeo/views.py](../../progeo/views.py)) whether the session belongs to an active superuser.
  - Sessions come only from `/aadmin/login/` and `/api/token/`, and both have the 2FA step.
  - A superuser who still has to set up 2FA (`TWO_FACTOR_REQUIRED_FOR_STAFF`) is refused.
  - Prometheus has no login of its own, so this check is all that protects it. Lifecycle endpoints (`/-/reload`, `/-/quit`) are reachable for superusers.
- **Grafana auth proxy:** nginx sends the Django user name in `X-WEBAUTH-USER`, and Grafana creates the user on the first visit as org admin.
  - Grafana accepts the header only from nginx's fixed address on `monitoring_net` (`MONITORING_NGINX_IP`, default `172.31.250.250`, inside `MONITORING_SUBNET`).
  - Requests over the published port (SSH tunnel) come from another address, so they get the normal login.
- **Flower** needs basic auth (`FLOWER_USER` / `FLOWER_PASSWORD`), behind nginx as well.
- **Grafana:** sign-up and anonymous access are off, and so are update checks and the news feed, so it runs offline.

## Notes

- **Retention:** `PROMETHEUS_RETENTION_TIME` (30d) and `PROMETHEUS_RETENTION_SIZE` (5GB), whichever limit is hit first.
- **~1000 project databases:** the postgres job is scraped every 60s with a 45s timeout, because the stats of every database take a few seconds.
  - Its dashboard panels use a minimum interval of 2m.
  - Database sizes come from a second exporter (`progeo-postgres-sizes-exporter`, job `postgres-sizes`), scraped only every 15 minutes: `pg_database_size()` of every database costs the server about 3s of work.
- **Overview:** [overview.json](grafana/dashboards/overview.json) combines API, Celery, cron jobs, Alertmanager notifications, log warnings/errors, Docker/host and PostgreSQL on one page.
- **Log files:** [alloy/config.alloy](alloy/config.alloy) tails `logs/backend/*.log` and `errors.jsonl` (mounted read-only) and labels each line with `file` and `level`.
  - `level` comes from `[INFO]`, `INFO ...` or the JSON `level`; lines without one (shell output, other console tags) get `level="unknown"`.
  - `[RUNTIME]` lines (one per timed request; only with `REQUEST_RUNTIME_LOG=1`, otherwise DEBUG records) get `level="RUNTIME"`, so they can be filtered out.
  - Backend lines look like `[2026-11-29 13:27:00] [INFO] [progeo.helper.cacher] - [CACHE] ...`: the log helpers (`ilog`, `wlog`, `elog`, ...) log through `logging` on their module's logger, the `[TAG]` starts the message. Colour codes only on a terminal, never in the log files.
  - `token=...` values are masked before a line is sent to Loki. The backend masks them in its own log lines too (`mask_sensitive` in `progeo/logging.py`); Alloy catches what slips through.
  - In `backend*.log` and `celery*.log` a traceback and the other follow-up lines of a record are one entry with its first line, and carry its level.
  - [errors.json](grafana/dashboards/errors.json) ("Errors and warnings") groups warnings and errors by message: numbers and ids become `N`, each message has its count, first and last occurrence, and a click shows its lines. "New messages" are those that did not occur in the 7 days before the selected range.
    - Every record is counted once: `errors.jsonl` holds all WARNING+ records of the Python loggers, so their copies in `backend.err.log` and `celery*.log` are left out. 4xx client errors (scanners, expired tokens) are not in `errors.jsonl`; they have their own collapsed row.
  - Alerts on log lines are in [loki/rules/alerts.yml](loki/rules/alerts.yml): `LogErrors` (any error line within 10 minutes) and `LogErrorBurst` (more than 20). Loki's ruler evaluates them and sends them to Alertmanager, so they are mailed like the Prometheus alerts.
  - Rotated copies (`*.log.prev`, `*.log.1`) are skipped, they hold the same lines again.
  - Lines carry the time Alloy read them, not the time in the line. On its first start Alloy begins at the end of each file, so older lines never reach Loki.
  - [logs.json](grafana/dashboards/logs.json) ("Progeo Logs") browses all lines by file, level and text; the overview shows only WARNING/ERROR/CRITICAL.
  - In Explore: `{job="progeo-backend", file="daily.log"} |= "dbbackup"`.
  - `LOKI_RETENTION_PERIOD` must be a multiple of 24h.
- **nginx log (client IPs):** Alloy also reads the Docker json logs (`/var/lib/docker/containers`, mounted read-only) and keeps only the lines of containers labelled `progeo_loki=nginx` (`progeo-nginx` in `docker-compose.prod.yml`; the label is written into each log line by the `json-file` option `labels`).
  - Labels: `job="progeo-nginx"`, `stream` (`stdout` = access log, `stderr` = error log) and `status` on access lines. The client IP stays in the line: one label value per address would overload Loki.
  - Who sent a request, and what else came from that address: `{job="progeo-nginx"} |= "/api/v2/"`, then `{job="progeo-nginx"} |= "203.0.113.77"`. 404s by path: `sum by (status) (count_over_time({job="progeo-nginx", status=~"4.."}[1h]))`.
  - Tokens are masked twice: nginx's `sanitized` log format masks `?token=`, Alloy masks `token=` and the token path segments of the link routes (`/login/link/`, `/account/invite/`, `/password/reset/`, `/demo/login/`, one-click notifications ...), in the request and in the referer.
  - The lines carry nginx's own time (Docker's timestamp). Alloy starts at the end of each file, so older lines never reach Loki; IPs are kept for `LOKI_RETENTION_PERIOD`.
  - Only after `docker compose up -d progeo-nginx progeo-alloy`: the label and the log options take effect when the container is created.
- **Cron jobs:** [cronjobs.json](grafana/dashboards/cronjobs.json) shows last run, last success age, duration and running state. The wrapper [run_job.sh](../backend/cronjobs/run_job.sh) writes status files to `CRON_STATUS_DIR` (default `LOG_DIR/cron`); the backend exposes them at `/metrics`.
- **Database writes:** [database-writes.json](grafana/dashboards/database-writes.json) counts HTTP write requests per account database. It is a top-20/top-10 view so an installation with ~1000 databases stays cheap to query; the metric itself is a lightweight counter, not a SQL statement counter.
- **Dashboards** are generated JSON in [grafana/dashboards](grafana/dashboards). Grafana re-reads them every 30s.
  - Changes made in the UI can't be saved over them. Use "Save as" for your own copy, or edit the JSON.
- **Celery queue backlog** is the length of the redis list `celery` in db 0.
  - Flower only knows tasks it has seen since its own start, so task counters reset when it restarts.
- **Celery task performance:** [celery.json](grafana/dashboards/celery.json) has a task filter and "Performance by task": runs, failures, average/median/p95 runtime and the worker time each task used. A click on a task filters the page by it.
  - Median and p95 are estimates between Flower's histogram buckets (`FLOWER_TASK_RUNTIME_METRIC_BUCKETS`).
  - `CeleryTaskSlow` fires when a task's average runtime of the last hour is above 5s and more than 3 times its average of the 7 days before.
- **Spike investigation:** [spikes.json](grafana/dashboards/spikes.json) answers "what caused that CPU or memory peak". "Peaks by container" lists average and maximum per container; below it, CPU and memory by container share one time axis and one crosshair with what was running: API views by time spent, Celery task starts, cron jobs, PostgreSQL, disk, swapping and the logs.
  - Drag over a spike to zoom in; every panel follows. Vertical lines mark container restarts (red), cron job starts (blue, without `measure`, which runs every 5 minutes) and alerts that started firing (orange).
  - "Pressure" is the kernel's PSI: the share of time processes waited for CPU, memory or disk. Usage shows how much was used, pressure shows whether it was too little.
  - `progeo-backend` is one container for the API, the Celery workers and the cron jobs. The row "Inside progeo-backend" splits its CPU and memory by process group: `api`, `celery worker`, `celery beat`, `manage.py <command>`, `cron <job>` and `supervisord`.
    - The groups are the rules in [process-exporter/config.yml](process-exporter/config.yml); child processes count for their parent's group. A process that matches no rule is not counted.
    - `progeo-process-exporter` runs in the host's process namespace (`pid: host`) as root with `SYS_PTRACE` and nothing else: it needs both to read the memory maps of other users' processes, so shared memory of the worker processes is counted once.
- **Agent report:** the link "Generate Agent-Report" at the top of every dashboard downloads a zip with `report.json` and `PROMPT.md`.
  - `report.json` holds the firing alerts, errors and warnings grouped by message (with the newest record and its traceback), Celery tasks, cron jobs, API views, PostgreSQL statements, host and containers, notifications and backups of the last 24 hours (`/agent-report/?hours=72` for another period, at most 168).
  - [PROMPT.md](agent-report/PROMPT.md) tells a coding agent how to read it and how to work through the findings. Unpack the zip in the repository and point the agent at `agent-report/PROMPT.md`.
  - [server.py](agent-report/server.py) (`progeo-agent-report`) builds it on request; nginx lets only Django superusers through. A section whose source can't be read is listed under `failed_sections`, the rest is still delivered.
  - Without the browser, over the SSH tunnel: `python docker/monitoring/agent-report/server.py --write tmp/agent-report` with `PROMETHEUS_URL`, `LOKI_URL`, `ALERTMANAGER_URL` and `AGENT_REPORT_AUTH` set as described at the top of the file.
- **Alerts:** a dead target (`ScrapeTargetDown`) suppresses the warnings of the same job.
  - The same unresolved alert is mailed again every 6h.
- **Raspberry Pi:** cAdvisor needs the memory cgroup (`cgroup_enable=memory` in `/boot/firmware/cmdline.txt`).
  - Its expensive metrics are disabled (`--disable_metrics`).
