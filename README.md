# Progeo Docker Setup

## TL;DR

Run this in an empty directory on a fresh Ubuntu/Debian host to clone the repo there and prepare the system:

```bash
sudo apt-get install -y git   # if missing
git clone https://github.com/Progeo-Monitoring-GmbH/detection-docker-setup.git .
sudo bash scripts/install.sh
```

Then edit `.env` and `django.env` and build/start all containers:

```bash
sudo bash scripts/finalize-install.sh
```

Optional: `git clone --branch <branch> ...` and `sudo BRANCH=<branch> bash scripts/install.sh` to use another branch. Re-running the installer inside an existing checkout updates it via `git pull`.

Without git on the host, download the installer and **read it before you run it as root**. It clones the repo into the current directory, which must stay empty, so save it elsewhere:

```bash
curl -fsSL https://raw.githubusercontent.com/Progeo-Monitoring-GmbH/detection-docker-setup/main/scripts/install.sh -o /tmp/progeo-install.sh
less /tmp/progeo-install.sh
sudo bash /tmp/progeo-install.sh && rm /tmp/progeo-install.sh
```

## What gets started

`docker compose` runs these services:

- `progeo-database` (PostgreSQL)
- `progeo-redis` (Redis)
- `progeo-backend` (Django API)
- `progeo-frontend` (Frontend)
- `progeo-nginx` (reverse proxy, ports `80` and `443`)

The optional profile `monitoring` adds Prometheus, Grafana, Alertmanager, Flower and exporters (see [docker/monitoring/README.md](docker/monitoring/README.md)).

## 1) Prepare environment files

Required files in project root:

- `.env` (from `.env.template`)
- `django.env` (from `django.env.template`)

Neither file goes into an image (the images are public on Docker Hub). The backend mounts both read-only and reads them when the container starts. After changing them, `docker compose up -d --force-recreate progeo-backend` is enough; no rebuild is needed.

You can prepare system packages and env files with the setup script:

```bash
sudo bash scripts/setup_system.sh
```

The script will:

- install `git` and Docker Compose
- configure UFW to allow only `22`, `80`, `443`
- create `.env` / `django.env` from templates if missing
- replace all `~` placeholders in both env files with random characters

## 2) Build and start containers

```bash
docker compose build
docker compose up -d
```

### Release images and signing keys

`scripts/build_push_images.sh` (Windows: `scripts/build_push_images.ps1`) builds the images, tags them and pushes them to Docker Hub with Docker Content Trust. Servers pull them with `docker-compose.prod.yml`.

- The cosign key pair for image signatures lives in `secrets/cosign/` (`cosign.key`, `cosign.pub`), git-ignored like all of `secrets/`. The build scripts don't use it yet.
- Keep `cosign.key` only on the build machine, or better in the secret store of the CI. It never belongs on a server. A server that verifies images only needs `cosign.pub`.

## 3) Useful commands

The backend image loads `/etc/profile` from `.bashrc` for interactive Bash
sessions, so its `dbbackup`, `dbrestore` and `venv` aliases are available to
root and the `progeo` user. Rebuild and recreate the backend container after
changing the image. For an existing container, use `bash -l` to load the
profile without rebuilding. Aliases are for interactive shells, not direct
`docker exec` commands.

```bash
# Follow backend logs
docker logs -f progeo-backend

# Enter backend container
docker exec -it progeo-backend bash

# Stop everything
docker compose down

# Full reset (removes DB container + volume, then rebuilds)
docker rm -f progeo-database
docker volume rm detection-docker-setup_postgres_data   # <checkout folder>_postgres_data
docker compose down
docker compose build
docker compose up -d

# Reclaim unused Docker disk space
bash scripts/reclaim_docker_space.sh

# Also remove unused volumes
bash scripts/reclaim_docker_space.sh --volumes

# Uplink: DHCP while its lease gives internet access, otherwise the static address from .env (UPLINK_MODE, UPLINK_STATIC_*, scripts/README.md)
sudo bash scripts/setup_uplink_network.sh
# Does the device hold its static address? Writes logs/uplink/latest.log
sudo bash scripts/setup_uplink_network.sh --verify

# Setup persistent reverse SSH shell tunnel (autossh + systemd)
sudo bash scripts/setup_reverse_ssh_shell.sh --server ubuntu@example.com --remote-port 22022

# Start cad_factory build in background so SSH disconnect does not kill it
bash scripts/build_cad_factory_resilient.sh start

# Check if background build is still running
bash scripts/build_cad_factory_resilient.sh status

# Follow background build logs
bash scripts/build_cad_factory_resilient.sh logs
```

## Backups

Every night at 23:53 German time, the cron job `daily` ([docker/backend/cronjobs/daily.sh](docker/backend/cronjobs/daily.sh)) dumps every database into `media/backup`. Its log, `logs/backend/daily.log`, survives container restarts. The job's own log timestamps are UTC: only crond runs on Berlin time ([docker/backend/supervisord.conf](docker/backend/supervisord.conf)). The dump file names are Berlin time all the same: Django sets the process time zone to `TIME_ZONE` ([docs/todo/timezones.md](docs/todo/timezones.md)).
The created dump files are then registered in the backup models with `manage.py sync_backups`, so the backup list in the UI is current before anything is transferred.
Right after that, `manage.py transfer_backups` sends the newest dump of each database to a backup server over SFTP:

- All dumps go as **one** tar file, `<BACKUP_REMOTE_PATH>/progeo-<YYYY-MM-DD-HHMMSS>.tar.gpg`, together with a `.sha256` file.
  - The tar is **OpenPGP-encrypted** (gpg, AES-256) for the public key(s) in `secrets/backup/backup-public-key.asc` before it leaves the host. Only the matching private key can open it. That key lives neither on this host nor on the backup server.
  - Without a usable public key, nothing is sent. Backups are never transferred unencrypted.
  - The file is streamed through gpg straight to the server, so it needs no extra local disk space. Nothing unencrypted is written along the way.
  - It is uploaded as `.part` and renamed once complete, so a bundle with its final name is always whole.
- Only dumps from the last 20 hours are sent. A database whose dump failed that night is reported, not sent with an older dump.
- The server keeps the newest `BACKUP_REMOTE_KEEP` bundles (default 14). Older ones are deleted.
- Each run writes its result to `logs/backend/backup_transfer.json`. With the monitoring profile, the alerts `BackupTransferFailed`, `BackupTransferStale` (no success for 30h) and `BackupTransferIncomplete` fire from it.

### Setup

1. Create the SSH key on the host. `secrets/` is git-ignored and mounted read-only into the backend:
   ```bash
   mkdir -p secrets/backup
   ssh-keygen -t ed25519 -N "" -C "progeo-backup" -f secrets/backup/id_ed25519
   ```
2. Add `secrets/backup/id_ed25519.pub` to `~/.ssh/authorized_keys` of the user on the backup server.
   - Ideally that user is SFTP-only.
3. Get the server's host key. Only this key is accepted, so a changed or spoofed server is refused:
   ```bash
   ssh-keyscan -p 22 -t ed25519 <backup-host>
   ```
4. Create the encryption key pair on an **admin machine**, not on this host and not on the backup server:
   ```bash
   gpg --quick-generate-key "Progeo Backup <backup@progeo.com>" ed25519 cert never   # asks for a passphrase
   gpg --quick-add-key <fingerprint> cv25519 encr never                              # fingerprint from the line above
   gpg --armor --export backup@progeo.com > backup-public-key.asc
   gpg --armor --export-secret-keys backup@progeo.com > backup-private-key.asc
   ```
   - Copy **only** `backup-public-key.asc` to `secrets/backup/` on this host. A private key in that file is refused. `backup-private-key.asc` must not be on any server, staging included (the backend warns with `progeo.W020`).
   - Store `backup-private-key.asc` and its passphrase offline, in two separate places (e.g. password manager and safe). **Without it, no backup can be restored.**
   - Several admins: put all their public keys into the one `.asc` file (`gpg --armor --export <fpr1> <fpr2>`). Any one of them can then decrypt.
5. In `.env`, fill in `BACKUP_REMOTE_HOST`, `BACKUP_REMOTE_USER`, `BACKUP_REMOTE_HOST_KEY` (the line from step 3) and `BACKUP_REMOTE_PATH`.
   - Use `BACKUP_REMOTE_PASSWORD` only if the server has no key login.
6. Rebuild and restart the backend (it needs `paramiko` and `gpg`), then test:
   ```bash
   docker compose build progeo-backend && docker compose up -d progeo-backend
   docker exec progeo-backend python manage.py transfer_backups --dry-run   # what would be sent, for which key
   docker exec progeo-backend python manage.py transfer_backups             # send now
   ```
7. Do a test restore once (see below), so you know the private key and passphrase work.

### Restore from the backup server

On the admin machine with the private key (`gpg --import backup-private-key.asc` once):

```bash
sha256sum -c progeo-2026-10-26-235301.tar.gpg.sha256
gpg --decrypt progeo-2026-10-26-235301.tar.gpg | tar -x -C restore/
```

Then copy the dumps from `restore/` into `media/backup` on the host and restore them:

```bash
docker exec progeo-backend python manage.py handle_all_dbs --command=dbrestore
```

Bundles from before the encryption are plain `progeo-*.tar` files. Unpack those with `tar -xf`. They are deleted as they age out of `BACKUP_REMOTE_KEEP`.

## Staging server

The staging server runs under `staging.api.progeo.com` and `staging.dashboard.progeo.com`. It holds a copy of the live databases:

- Every night the live server sends tonight's dumps to it (`transfer_backups --target staging`, right after the backup transfer in `daily.sh`).
- The dumps are encrypted for the staging server's **own** key pair. That key opens these bundles only, never the backup server's.
- On the staging server, `import_live_backup` checks, decrypts and unpacks a bundle into `media/backup` and restores exactly those dumps (`restore_backups`).
- Live connects to staging, never the other way round. The staging server needs no access to the live server or the backup server.

### .env / django.env of the staging server

The databases hold real customers. In `django.env` and `.env` of the staging server, set:

| Setting | Value | Why |
| --- | --- | --- |
| `SMS_DRY_RUN` / `MESSENGER_DRY_RUN` | `1` | SMS and messenger messages (Signal, WhatsApp, Matrix) are only logged. Notifications of a location only go out once staff switch them on (`ProgeoLocation.notifications_disabled`, see docs/notifications.md). |
| `BACKUP_REMOTE_HOST` | empty | Otherwise staging's dumps land between the live bundles on the backup server and push them out. |
| `STAGING_REMOTE_HOST` | empty | Staging sends nothing anywhere. |
| `VITE_SERVER_ENV` | `staging` | Build arg of the frontend image: shows the pink staging frame and the always-visible "Staging Server" banner. A host name containing `staging` enables it too. |
| `DNS_FRONT_NAMES` / `DNS_BACK_NAMES` | `"staging.dashboard.progeo.com localhost"` / `"staging.api.progeo.com"` | nginx `server_name`. |
| `FRONTEND_URL`, `FULL_BACKEND_URL`, `BACKEND_URL`, `MONITORING_URL` | the `staging.` names | Links in mails, Grafana. |
| `DEVICE_SAMPLE_BASE_URL` | `https://staging.api.progeo.com` | Device configs made on staging must not point at live. |
| `ALLOWED_ORIGINS` | the `staging.` origins | CORS / CSRF. |
| `CERT_PATH` | `/etc/letsencrypt/live/staging.api.progeo.com` | See below. |
| `ALERT_SERVER_NAME` | `staging` | Alerts must not look like live. |
| `TWO_FACTOR_ENCRYPTION_KEY` | the **live** server's value | The 2FA keys in the imported databases are encrypted with live's key. With another key no code fits ("can't be decrypted" in the backend log), so users with 2FA can't log in. With live's key, the same authenticator app works on both servers. Live must have the key set explicitly. Without it, the key is derived from live's `SECRET_KEY`, which must never go to staging. In that case set the key on live first (`scripts/rotate_secrets.sh`). After every rotation on live, copy the new value to staging. |

For the MCP server of the colleagues' AI agents (staging only), also set `MCP_ENABLED=1` and `MCP_TOKEN_SECRET`: see [docs/mcp.md](docs/mcp.md).

Also check the jobs that talk to the outside world, e.g. the Airtable sync (`AIRTABLE_*`). Switch them off with `CELERY_DISABLED_TASKS` / `CRON_DISABLED_JOBS` where staging must not write.

### Certificate (on the staging server)

1. Point the DNS A records of `staging.api.progeo.com` and `staging.dashboard.progeo.com` to the staging server. Port 80 must be reachable.
2. Request the certificate while nginx still runs with the old config. It serves the ACME challenge from `/var/www/certbot`. Put `staging.api.progeo.com` first, because certbot names the directory after the first domain:
   ```bash
   sudo bash scripts/setup_certbot.sh admin@progeo.com staging.api.progeo.com staging.dashboard.progeo.com
   ```
3. Set the `.env` values above and recreate nginx, which reads `CERT_PATH` only at start: `docker compose up -d --force-recreate progeo-nginx`.
4. Remove the copied `api.progeo.com` certificate from the staging server. Its renewal can only fail there, because the challenge goes to the live server. Every failure counts against Let's Encrypt's per-account limit, which the copied account shares with the live server:
   ```bash
   sudo certbot delete --cert-name api.progeo.com   # local files only - check the name with: certbot certificates
   ```
   **Never `certbot revoke` there.** The copy may be the very certificate the live server uses.

### Data transfer setup

1. **Staging server**: make the key pair. The private key stays here, without a passphrase, so the import runs unattended. Otherwise set `STAGING_IMPORT_GPG_PASSPHRASE`.
   ```bash
   mkdir -p secrets/backup && cd secrets/backup
   export GNUPGHOME="$(mktemp -d)"
   gpg --batch --pinentry-mode loopback --passphrase "" --quick-generate-key "Progeo Staging <staging@progeo.com>" ed25519 cert never
   gpg --batch --pinentry-mode loopback --passphrase "" --quick-add-key "$(gpg --list-keys --with-colons | awk -F: '/^fpr/ {print $10; exit}')" cv25519 encr never
   gpg --armor --export > staging-public-key.asc
   gpg --batch --pinentry-mode loopback --passphrase "" --armor --export-secret-keys > staging-private-key.asc
   chmod 600 staging-private-key.asc && rm -rf "$GNUPGHOME"
   ```
   `import_live_backup` loads `secrets/backup/staging-private-key.asc`, or every file of the comma-separated list in `STAGING_IMPORT_GPG_KEY_FILE` that exists. gpg takes the one the bundle is encrypted for.
   - **Never put `backup-private-key.asc` on the staging server** (or any other server). It opens every bundle on the backup server, so a compromised staging server would expose all live backups. It belongs on the admin machine only (see "Backups"). Staging only needs its own key, because live encrypts the staging bundles for it.
   - If it is there anyway, the backend warns at every start (`progeo.W020`, on live and on staging with `STAGING_AUTO_IMPORT`) and `import_live_backup` logs a warning.
2. **Staging server**: allow the live server's backup SSH key (`secrets/backup/id_ed25519.pub` on live) for the user `progeo`, restricted to SFTP. Add it as one line to `~progeo/.ssh/authorized_keys`:
   ```text
   restrict,command="/usr/lib/openssh/sftp-server" ssh-ed25519 AAAA... progeo-backup
   ```
3. **Live server**: copy `staging-public-key.asc` (the public key **only**) to `secrets/backup/`. In `.env`, set `STAGING_REMOTE_HOST`, `STAGING_REMOTE_USER=progeo` and `STAGING_REMOTE_HOST_KEY`:
   ```bash
   ssh-keyscan -p 22 -t ed25519 staging.api.progeo.com
   ```
   The bundles land in `~progeo/detection-docker-setup/media/staging` (`STAGING_REMOTE_PATH`). The newest 2 are kept.
   - If the staging server is a disk copy of the live server, both have the same SSH host key. Then the key pinning can't tell them apart. Make new host keys on staging first: `sudo rm /etc/ssh/ssh_host_* && sudo dpkg-reconfigure openssh-server`.
4. **Live server**: test, then restart the backend so `daily.sh` picks it up:
   ```bash
   docker exec progeo-backend python manage.py transfer_backups --target staging --dry-run
   docker exec progeo-backend python manage.py transfer_backups --target staging
   ```
   The result goes to `logs/backend/backup_transfer_staging.json`.

### Remove the backup private key from a server

Older setups put `backup-private-key.asc` on the staging server (it was in the default of `STAGING_IMPORT_GPG_KEY_FILE`). On the staging server **and** the live server:

1. Make sure the admin machine has a working copy first: decrypt one bundle from the backup server with it (see "Restore from the backup server"). Only then delete the server copy.
2. Look for private keys. Only `staging-private-key.asc` may be on the staging server, none at all on the live server:
   ```bash
   ls -l secrets/backup/
   grep -n "STAGING_IMPORT_GPG_KEY_FILE" .env django.env
   ```
3. Delete the backup private key and drop it from `STAGING_IMPORT_GPG_KEY_FILE`. Without the line, the default (`/etc/progeo/backup/staging-private-key.asc`) applies:
   ```bash
   shred -u secrets/backup/backup-private-key.asc
   ```
4. Recreate the backend and check that `progeo.W020` is gone:
   ```bash
   docker compose up -d --force-recreate progeo-backend
   docker exec progeo-backend python manage.py check
   ```
5. Staging: `import_live_backup --list` and the next nightly import must still work. Live encrypts the staging bundles for the staging key only (`transfer_backups --target staging --dry-run` on live shows the key).
6. If the staging server may have been compromised while the key was there, make a new backup key pair (see "Backups", step 4) and put its public key on the live server. Keep the old private key offline for the bundles already on the backup server.

### Refresh the staging data

```bash
docker exec -it progeo-backend python manage.py import_live_backup --list    # what arrived
docker exec -it progeo-backend python manage.py import_live_backup           # unpack, show what restore would do
docker exec -it progeo-backend python manage.py import_live_backup --apply   # drop + restore (asks first)
docker compose restart progeo-backend
```

- The restore replaces **all** databases of the staging server, including users and test data made there. Project databases that live doesn't have are dropped.
- If the staging code is newer than live, run `migrate` afterwards.

**Every night, automatically:** set `STAGING_AUTO_IMPORT=1` in the staging server's `.env` (never on live) and restart the backend. `CRON_DISABLED_JOBS` must not contain `all` or `staging-import`; to switch off only the other jobs, use `CRON_DISABLED_JOBS=half-hour,measure,daily,weekly`. At 03:00, the cron job `staging-import` (`docker/backend/cronjobs/staging-import.sh`) checks for a bundle it hasn't imported yet. If there is one, it stops the backend and celery, runs `import_live_backup --apply --noinput --workers 2`, then starts them again. The backend start runs the migrations and the sync steps. Nights without a new bundle change nothing.

- Result: `logs/backend/staging-import.log`, and `logs/backend/staging_import.json` (last run, bundle, error). A failed run raises the `CronJobFailed` alert. A failed import is retried the next night.
- `import_live_backup --apply` refuses to run while `STAGING_REMOTE_HOST` is set: that server is the live server.

## Website progeo.com (live server)

`progeo.com` and `www.progeo.com` point to the live server. Its nginx splits the requests ([website.conf.template](docker/nginx/conf.d/website.conf.template)):

| Path | Goes to | Why |
| --- | --- | --- |
| `/GeobaseWEB/...` (http and https) | the old hosting `92.204.43.24`, host name `progeo.com` ([geobase_oldhost.conf](docker/nginx/snippets/geobase_oldhost.conf)) | The geologger PCs keep using the old PHP folders, Basic Auth included. Plain http without a redirect, as before. |
| everything else | the website on Netlify, `apex-loadbalancer.netlify.com` resolved at runtime ([website_proxy.conf](docker/nginx/snippets/website_proxy.conf)) | Netlify picks the site by host name. Plain http is redirected to https first. |

Netlify asks for `progeo.com ALIAS apex-loadbalancer.netlify.com`. Don't set it, even at a DNS provider that offers ALIAS: `progeo.com` must point to this server, or GeobaseWEB breaks. nginx follows that name instead. Netlify's domain settings will keep showing the DNS as not configured; that warning is expected.

Both are proxied, not redirected: the geologgers follow no redirects. `api.`, `dashboard.` and the matrix names are unchanged. `progeo.stthomas.de` is not usable as the GeobaseWEB target: it is only a wildcard DNS entry and answers 404 everywhere.

It depends on the old hosting package keeping `progeo.com` registered. If the package is cancelled, GeobaseWEB stops working.

**Switching over:**

1. In the live server's `.env`, set `WEBSITE_NAMES="progeo.com www.progeo.com"`. Then deploy the new nginx image and run `docker compose up -d --force-recreate progeo-nginx`. The start log shows `website block 'progeo.com www.progeo.com'`. The block needs `ENABLE_SSL=true`.
2. Test before touching the DNS (`-k`: the certificate does not list progeo.com yet). All three requests must answer like the live site does today:
   ```bash
   curl -sI -H "Host: progeo.com" http://5.189.146.243/GeobaseWEB/Afvalzorg/catch.php      # 401, realm "GeoBaseWEB"
   curl -skI --resolve progeo.com:443:5.189.146.243 https://progeo.com/GeobaseWEB/Afvalzorg/index.html   # 401
   curl -skI --resolve progeo.com:443:5.189.146.243 https://progeo.com/                    # 200, server: Netlify
   ```
3. At Strato, set the A record of `progeo.com` to `5.189.146.243` (TTL is 150 s). `www` is a CNAME and follows. MX (`smtpin.rzone.de`) and SPF don't depend on the A record.
4. Once the DNS answers with the new address, add the names to the existing certificate. Pass **all** names it holds already (`sudo certbot certificates`). Otherwise certbot makes a second certificate that nginx doesn't use:
   ```bash
   sudo certbot certonly --webroot -w /var/www/certbot --expand --cert-name api.progeo.com \
     -d api.progeo.com -d dashboard.progeo.com <other names it already has> -d progeo.com -d www.progeo.com
   docker exec progeo-nginx nginx -s reload
   ```
   Until then, browsers show a certificate warning on `https://progeo.com`. The geologgers on plain http are not affected.
5. Rollback: set the A record back to `92.204.43.24`.

## Usage analysis

`ACTIVITY_TRACKING_ENABLED=1` in `.env` records how normal users use the portal (`ProgeoActivity`, [progeo/helper/activity.py](progeo/helper/activity.py)): logins, page views with the time the page was visible, and clicks (the element's `data-testid`, never its text). Off by default.

- Only users who accepted "Usage statistics" in the privacy banner are tracked. Staff and superusers are never tracked, also not while a superuser is logged in as someone else.
- Stored per event: user, a random id per browser tab, kind, path with ids replaced (`/location/:id/analysis`), click target, duration, time. No IP address, no user agent.
- Events older than `ACTIVITY_RETENTION_DAYS` (default 180) are deleted every night at 04:24 by the celery task `cleanup_activity`. It runs while tracking is off too, and `CELERY_DISABLED_TASKS` can switch it off like the other tasks.
- Analysis: the Django admin (`Progeo activities`) and, for staff, `GET /v1/activity/summary/?days=30` (page views with average/median duration per path, top click targets, logins and active users per day).
- The privacy policy (`frontend/src/main/privacyPolicyContent.tsx`) describes it. Change both together.

## Pattern login

`PATTERN_LOGIN_ENABLED=1` in `.env` lets users log in by drawing a pattern on a 3x3 grid instead of typing e-mail address and password ([progeo/helper/pattern_login.py](progeo/helper/pattern_login.py), page `/login/pattern`). Off by default. It is meant for installations where security is not the first concern - a touch display on site - and not for a portal that is reachable from the internet: there are only about 380 000 patterns, and a pattern can be read off the display by anyone watching.

- The pattern alone signs the user in, so it exists only once: a pattern that is somebody's already is refused. At least 6 points, every point once.
- Each user sets, changes and removes the pattern in "Mein Konto" (the password is asked). Staff see who has one in the Django admin (`Login patterns`); deleting a row removes the pattern.
- Not for users with 2FA and not for the demo user. Staff and superusers only with `PATTERN_LOGIN_ALLOW_STAFF=1` (not recommended).
- Wrong patterns are slowed down per client like wrong passwords (3 free, then a doubling wait, locked after 10 in 15 minutes); a user can set a pattern 5 times per hour.
- Only a hash keyed with `SECRET_KEY` is stored. After a new `SECRET_KEY` (`scripts/rotate_secrets.sh`) the patterns are removed and the users draw a new one.

## Notifications (offline / alarm)

Offline devices and unacknowledged alarms are reported to the subscribers of a location in stages: first notice, reminders, Objektleitung, escalation. Every mail has an acknowledge link and an unsubscribe link. Offline mails go out only between 09:00 and 22:00; alarms go out at any time. Staff see each location's phase under Staff → Benachrichtigungen. Details, settings and rollout: [docs/notifications.md](docs/notifications.md).

## Migration info mail (one-time)

To invite the users of the old platform, the one-time campaign `manage.py migration_invites` sends each of them an info mail. The mail links to a page where they choose a password and are then signed in. Batches go out every 10 minutes (09:00-22:00, at most `MIGRATION_INVITES_PER_HOUR` per hour), only while `MIGRATION_INVITES_ENABLED=1`; switch it off when the campaign is done. Runbook: [docs/migration_invites.md](docs/migration_invites.md).

## Notes

- Most service ports are controlled via `.env` variables.
- Public entry points are exposed by Nginx on `80`/`443`.
- PostgreSQL now binds to localhost by default through Compose. To intentionally expose it, set `LIMITED_ACCESS=0.0.0.0:` in `.env`.

## Local Network CORS (Lightweight)

To allow a frontend on this machine or the LAN (e.g. the Vite dev server on `http://192.168.x.x:3000`) to send credentialed requests, set `CORS_ALLOW_LOCAL_ORIGINS=1` in `django.env` (default: on when `DEBUG`). It allows `localhost`, `127.0.0.1`, `0.0.0.0` and `192.168.x.x` on any port (the regexes are fixed in `progeo/settings.py`). The docker frontend calls the backend same-origin and needs none of this.
