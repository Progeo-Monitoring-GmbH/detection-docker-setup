# Security audit – detection-docker-setup

Date: 2026-11-14 · Branch: `staging` · Type: white-box code and configuration review

> **Status 2026-12-03 (spot check, not a re-audit).** File/line references below are from
> 2026-11-14 and have drifted (models, admin and serializers are packages now).
>
> - Fixed in code: **A1** (2026-12-03: mkcert removed from the nginx image, no `COPY` of
>   `.mkcert/`, `docker/nginx/ssl` in `.dockerignore`). Still to do: inspect the published
>   `nginx-*` tags; if one holds `rootCA-key.pem`, retire that CA wherever it is trusted and
>   delete the tags.
> - Verified fixed: **A5(a)** (the failure
>   counter is cleared only after the 2FA check, `progeo/authentication.py`), **B2** in part
>   (`BasicAuthentication` is no longer a default class; `progeo/checks.py` warns if it comes
>   back), **B9** in part (`media/staging-private-key.asc` and `media/curl_post_3.php` are gone
>   locally).
> - Verified still open: **A2** (`setup_system.sh` still fills `~` with awk `rand()`), **A4**
>   (`BackupViewSet` is staff, not superuser), **A5(b)** (nginx still sends
>   `$proxy_add_x_forwarded_for`), **A6** in part (Postgres/Redis default to `127.0.0.1:`,
>   backend 8383 has no default), **B2** rest (`TWO_FACTOR_REQUIRED_FOR_STAFF` defaults to 0,
>   no `SESSION_COOKIE_AGE`), **B5** (`fields = "__all__"` in the device/account serializers),
>   **B14** (`.dockerignore` is no allowlist).
> - Not rechecked: everything else.
>
> The outside checks of section 5.3 are scripted in `scripts/monthly_security_check.sh`.

## 1. Scope and method

Reviewed: `docker-compose.prod.yml`, all Dockerfiles and start scripts, the
nginx configuration, `progeo/settings.py`, the env templates, the monitoring
and Matrix setup, the Django application (auth, permissions, ingestion,
uploads, backups, websockets, Docker agent), the React frontend, `scripts/`,
`.github/` and the ignore files.

What this audit is **not**:

- No running server was tested. Nothing was exploited; every finding is traced
  in code or configuration. Findings marked *(traced)* follow from reading the
  code path and were not reproduced.
- The production and staging hosts were not inspected (their real `.env`,
  firewall, sshd, published ports).
- The images published on Docker Hub were not pulled. A1 was confirmed in the
  locally built nginx image only.
- Not read in depth: `alarm_viewset`, `escalation_viewset`, `favorite_viewset`,
  `activity_viewset`, `alarm_report_viewset`, the lower half of
  `locations_viewset`, `helper/backup_import.py`, `helper/backup_transfer.py`,
  `v1/admin.py`, most of `tasks.py` and the management commands. The GPG/tar
  handling of the backup transfer is therefore unaudited.

Severity: **High** = an outsider or a low-privileged account gets far with
little effort. **Medium** = needs a precondition (an account, a stolen token,
a second bug). **Low** = hardening.

## 2. Where an attacker has the best chances

Ranked by "least effort for most gain":

1. **Forge an admin login from guessable keys (A2).** `setup_system.sh` fills
   `SECRET_KEY`, `SIGNING_KEY` and the superuser password from `awk`'s
   `rand()`, seeded by the clock. Whoever can narrow down the install time
   can rebuild the JWT signing key and sign a superuser token. No account
   needed.
2. **Inject measurements without any login (A3).** `GET /gprs_<n>.php` on
   port 80 accepts data for any project and creates unknown ones. False leak
   alarms, buried real readings, a flooded database.
3. **Walk around nginx (A6).** With the template defaults the backend (8383)
   and frontend (3003) listen on all interfaces, and Docker's own firewall
   rules bypass UFW. Rate limits, TLS and the scanner filter are skipped, and
   the client controls `X-Forwarded-*`.
4. **Guess passwords and 2FA codes without limit (A5).** The per-IP limits
   trust a header the client sends; the per-name counter is reset by a
   correct password before the 2FA code is checked.
5. **Go from staff to everything (A4, B4).** Any `is_staff` account can
   download a full database dump (sessions, API tokens, password hashes, all
   customers), restore an old one, or deactivate the superusers.
6. **Intercept TLS with the published CA key (A1).** The private key of the
   local mkcert CA is copied into the nginx image, which is public.
7. **One field device opens the others (A7, B1).** A controller's SSH tunnel
   key is a full login on the relay; a controller's transfer token writes
   data for every project.
8. **One XSS takes a session (B3).** An uploaded "Lageplan" may be HTML/SVG,
   is served from the portal origin, and the tokens sit in `localStorage`
   while the CSP is report-only.

## 3. Findings

### High

| ID | Finding | Evidence | Fix |
|---|---|---|---|
| A1 | **mkcert root-CA private key baked into the public nginx image.** Anyone who pulls the image can issue certificates that every device trusting this CA accepts. Confirmed in the local image `detection-docker-setup-progeo-nginx:latest` (`/etc/nginx/ssl/.mkcert/rootCA-key.pem`). Whether a pushed tag contains it depends on the build machine – check. | `docker/nginx/Dockerfile:37`; `.dockerignore` has no `docker/nginx/ssl` | Remove the `COPY` (the CA is created at runtime in the mounted volume anyway), add `docker/nginx/ssl` to `.dockerignore`. Inspect the published `nginx-*` tags; if the key is there, retire that CA on every machine that trusts it and delete the tags. |
| A2 | **Install-time secrets from a clock-seeded, non-cryptographic generator.** Affects `SECRET_KEY`, `SIGNING_KEY`, `REDIS_PASSWORD`, `DJANGO_SUPERUSER_PASSWORD` (8 characters), Grafana/Flower/hotspot passwords. With gawk the seed is the epoch second. | `scripts/setup_system.sh:115-134` | Generate from `/dev/urandom` (`openssl rand -base64 48`). Rotate the keys on every server installed with this script; make the superuser password ≥ 20 characters. |
| A3 | **Unauthenticated measurement injection (legacy GPRS).** The project id comes from the payload, not the URL; unknown ids auto-create location and device; the data is evaluated for alarms. | `progeo/v1/legacy/gprs.py:51-75`, `progeo/v1/legacy/executor.py:227-252,383-429,530`; nginx port 80 `location ~ ^/gprs_\d+\.php$` | Accept only an allowlist of real legacy project ids, never auto-create from this path, add an nginx `limit_req` and – if the SIM provider's address range is known – an IP allowlist. Plan the end of these controllers. |
| A4 | **Staff → superuser through database dumps.** The backup viewset is staff-only, the media view is superuser-only – inconsistent. Dumps are plain `.psql[.gz]` and contain `django_session`, `authtoken_token`, password hashes and device tokens. Staff can also restore and delete all. | `progeo/v1/viewsets/backup_viewset.py:129-132,209-306` vs. `progeo/v1/viewsets/base_viewsets.py:84-86` | Make the whole `BackupViewSet` superuser-only. Exclude or empty the session and token tables in dumps. |
| A5 | **Brute-force protection can be bypassed.** (a) `clear_failures` runs after the password, before the 2FA code – the per-name counter never reaches the limit for someone who knows the password. (b) Per-IP limits use `ipware`/DRF defaults, nginx *appends* to the client's `X-Forwarded-For`, so the client chooses its "IP". The same applies to the throttles of login link, password reset and access request. | `progeo/authentication.py:57`, `progeo/helper/two_factor.py:253-269`, `progeo/helper/login_throttle.py:24-33`, `docker/nginx/conf.d/progeo.conf.template:42` (and every other `$proxy_add_x_forwarded_for`) | Clear the counter only after password **and** code. In nginx send `X-Forwarded-For $remote_addr`; in Django trust exactly one proxy hop (`NUM_PROXIES=1`, ipware proxy count). |
| A6 | **Backend and frontend reachable around nginx; UFW does not help.** `LIMITED_ACCESS` unset = 8383 and 3003 on all interfaces. Docker publishes ports past UFW. The backend trusts `X-Forwarded-Proto`. `POSTGRES_PASSWORD="postgres"` is a fixed value in the template; `LIMITED_ACCESS=0.0.0.0:` would publish the database with it. | `docker-compose.prod.yml:34,77,215`, `.env.template:6-12,43`, `scripts/setup_system.sh:265-274` | Default `LIMITED_ACCESS=127.0.0.1:` (opt in on hotspot controllers only), add `DOCKER-USER` iptables rules, generate the Postgres password. Verify from outside with `nmap`. |
| A7 | **Reverse SSH tunnel: one device compromises the fleet.** The device key has no passphrase and is installed with `ssh-copy-id` – a normal shell login on the relay, from where the forwarded SSH ports of all devices are reachable. Runs as root, host key accepted on first use, bind address free. | `scripts/setup_reverse_ssh_shell.sh:131,139,150,173-180` | Relay account without shell; per key `restrict,port-forwarding,permitlisten="127.0.0.1:<port>"`; pin the relay host key; run autossh unprivileged; refuse non-loopback bind addresses. |

### Medium

| ID | Finding | Evidence | Fix |
|---|---|---|---|
| B1 | **Transfer tokens are not bound to a project or device** *(traced)*. One token from any controller's config writes measurements for any tenant; unbound legacy tokens can poll another device's command queue. Tokens are stored in plaintext, accepted as `?token=`, legacy ones never expire. | `progeo/v1/viewsets/device_viewset.py:333-388`, `progeo/authentication.py:145,175` | Bind each token to project + device hash and reject mismatches; re-issue legacy tokens; header-only for new firmware; store hashes. |
| B2 | **Session survives logout; "2FA required for staff" only checks JWTs.** `/api/token/` also creates a Django session; logout never ends it; no `SESSION_COOKIE_AGE` (14 days). A staff member without 2FA skips `TWO_FACTOR_REQUIRED_FOR_STAFF` with the session cookie, Basic auth or a DRF token. The flag is off by default. | `progeo/v1/viewsets/base_viewsets.py:191-192`, `progeo/middlewares.py:342-371`, `progeo/settings.py:141,259,266` | Flush the session on logout and in `revoke_user_tokens`; short `SESSION_COOKIE_AGE`; enforce the 2FA requirement in the authentication layer for every method; turn the flag on; drop `BasicAuthentication` from the defaults if nothing needs it. |
| B3 | **Stored XSS chain** *(traced)*. The Lageplan upload takes any file type and keeps the extension; the media view serves it inline with the guessed type from the portal origin. Tokens (incl. an impersonating superuser's own) are in `localStorage`; the dashboard CSP is report-only. | `progeo/v1/viewsets/status_viewset.py:680-695`, `progeo/v1/viewsets/base_viewsets.py:110-125`, `frontend/src/tokenRefresh.ts`, `frontend/src/main/impersonation.ts`, `progeo.conf.template:134` | Allowlist image types and verify with Pillow; serve media with `Content-Disposition: attachment` + `Content-Security-Policy: sandbox`; enforce the CSP; move the refresh token to an httpOnly cookie. |
| B4 | **Staff can act on superusers and other staff.** Deactivate a superuser, change a superuser's e-mail, grant `is_staff`, reset another staff member's password and 2FA. | `progeo/v1/viewsets/staff_admin_viewset.py:317-356,391`, `progeo/v1/viewsets/setup_viewset.py:178-199` | Any change to a superuser requires a superuser. Staff promotion and staff-on-staff resets superuser-only. Also: container stop/remove and logs (`docker_viewset.py:32-41`) superuser-only. |
| B5 | **Mass assignment and SSRF** *(traced)*. Device/Location serializers use `fields="__all__"`: a customer with edit rights can set `raw_hash`, `project_id`, `device_ip`. The config download/upload then makes the celery worker call any private `ip:port`. | `progeo/v1/serializers.py:119-121,253-268`, `progeo/helper/device_utils.py:16-92` | Explicit writable fields for non-staff; restrict device IPs to the controller subnet. |
| B6 | **E-mail change without re-authentication; e-mail doubles as login name.** A hijacked session becomes permanent via login link; setting one's e-mail to a victim's silently disables their links and can shadow their login. | `progeo/v1/viewsets/user_profile_viewset.py:165-212`, `progeo/authentication.py:36-42` | Require the password/OTP and confirm the new address by mail; enforce case-insensitive uniqueness across e-mails and usernames. |
| B7 | **No gate between "code pushed" and "running on live".** CI runs only on pushes to `staging` (not on PRs, so Dependabot PRs merge untested); `pip-audit`/`npm audit` don't block; images are built and pushed from a workstation; `IMAGE_VERSION` defaults to `latest`; signatures are never verified on pull; `cosign.key` is unused; `deploy.sh` builds whatever `git pull` brings; `install.sh` and Docker are installed via `curl \| sh`. | `.github/workflows/ci.yml:22,101,126,139`, `docker-compose.prod.yml:9,19,70,196,226`, `scripts/deploy.sh:81,104`, `scripts/install.sh:6` | CI on `pull_request`, blocking audits; build, scan, SBOM and cosign-sign in CI; deploy by digest after `cosign verify`; branch protection + 2FA on GitHub and Docker Hub. |
| B8 | **One database superuser for everything.** The app, cron and dbbackup all connect as `postgres` to ~1000 databases. Any SQL injection or backend compromise is the whole cluster, including `COPY ... PROGRAM` (code execution in the database container). | `progeo/settings.py:380-403`, `.env.template:42` | A non-superuser application role (owner of the app databases, `CREATEDB` only if needed); keep `postgres` for migrations/restore. |
| B9 | **Backups and keys live in the web-served directory.** Unencrypted dumps are in `media/backup`, the directory mounted into backend, frontend, nginx and the CAD container – one path bug away from a full leak. `media/staging-private-key.asc` and `media/curl_post_3.php` (device token for the production API, TLS check off) sit in `media/` here. Staging holds the backup private key by default and receives full production data; no anonymisation step was found (not exhaustively checked). | `docker-compose.prod.yml:79,219,257,279`, `progeo/settings.py:537,573` | Move dumps and keys out of `media/`; delete the PHP file and rotate that token; treat staging as production (same hardening) or scrub users/tokens on import. |
| B10 | **Backend container runs wider than needed.** supervisord and all cron jobs (incl. `manage.py` runs) are root; `NET_ADMIN`; no `no-new-privileges`, no `cap_drop`; `chmod -R o+rwX` on media and logs at every start; root appends to log files in a directory the app user can write (symlink → root write inside the container); host `/var/lib/misc` mounted rw; leftover Docker-socket code. | `docker-compose.prod.yml:81,145-149`, `docker/backend/start-supervisord.sh:7-41`, `docker/backend/supervisord.conf`, `docker/backend/Dockerfile` (crontab) | Run cron jobs as `progeo` (`su`/`crond` user crontab), `no-new-privileges`, `cap_drop: [ALL]` + only what is needed, drop the `o+rwX`, remove `fix_docker_socket_permissions`, `NET_ADMIN` only on hotspot controllers. |
| B11 | **CAD parser sandbox.** Untrusted DWG/PDF files are parsed (patched native parser, PyMuPDF) in a container that sees all of `media/` (backups included) and sits on `default_net` with internet access; no capability drop or resource limits. | `progeo/docker_agent/ops.py:269-303` | `network_mode: none`, mount only the input file and the output folder, `cap_drop=ALL`, `read_only`, memory and pids limits. |
| B12 | **Monitoring defaults.** Grafana falls back to `admin/admin`; every proxied user becomes org **Admin**; Prometheus runs with `--web.enable-lifecycle` and no auth on its network; Flower's password may be empty; cAdvisor is privileged with the host root mounted; Loki holds backend logs without auth (network-internal). | `docker-compose.prod.yml:456,510-531,591,708,718` | Fail on empty/default passwords; role `Viewer` by default; drop the lifecycle flag; review whether cAdvisor needs `privileged`. |
| B13 | **Host hardening is UFW only.** No sshd drop-in (keys only, no root), no fail2ban, no unattended-upgrades; `progeo` is in `sudo` and `docker`; env files not `chmod 600`; `hostapd.conf` world-readable; open hotspot if `CONTROLLER_PASSWORD` is empty. | `scripts/setup_system.sh:158-198,259,291`, `scripts/setup_wifi.sh:279-307,345` | Add these to `setup_system.sh`; refuse an empty hotspot password. |
| B14 | **Build context contains secrets.** `.dockerignore` misses `secrets/`, `cosign.*`, `docker/nginx/ssl`, `logs/`, `documentation/`, `.claude/`, `frontend/e2e/.auth`. Only A1 copies any of it today; one broad `COPY` would publish the rest. `npm-audit.log` is shipped in the frontend image. | `.dockerignore`, `docker/frontend/Dockerfile:17,43` | Switch to an allowlist (`*` + `!` entries). |

### Low

- **Lockout as denial of service:** 10 wrong passwords lock any login name for 15 minutes, unauthenticated (`helper/login_throttle.py`). Lock per name + IP once the IP is trustworthy (A5).
- **nginx:** no catch-all 443 server (the API block answers unknown host names); dashboard CSP report-only; rate limits only on login paths; `client_max_body_size 100M` everywhere; `/etc/letsencrypt` mounted read-write.
- **Staff file deletion via `Backup.name`** *(traced, untested)*: `delete_backup` joins the name without the containment check the download uses (`backup_viewset.py:249-252`).
- **Two setup actions without module permission** (`setup_viewset.py:216-253`).
- **TLS fallback to unverified** in the legacy import (`v1/legacy/executor.py:795-811`).
- **Hardcoded setup-network WPA password** in every provisioned config (`helper/device_provisioning.py:35`).
- **Cached answers outlive revoked access** for up to 15 minutes (`helper/cacher.py:20-26`).
- **Logs:** raw GPRS query strings, whole request bodies of `sample/debug`/`sample/catch`; only `token` is masked; `new_password`, `otp`, `wifi_pwd` are not stripped in `create_MfS_log`.
- **`change_password` is not throttled** (`user_profile_viewset.py:247`).
- **Frontend:** login `forward` not validated (`LoginForm.jsx:32`); backend-supplied URLs used as `href`; malformed `X-CSRFToken` header (`axiosConfig.tsx:88-93`).
- **Redis:** password on the command line (visible in `docker inspect`), one instance for broker, cache and channels.
- **Third-party images** pinned by tag, not digest; CI actions pinned by major tag.
- **Password policy:** Django's default minimum of 8 characters.
- **Local dev files:** `django.env` here has `DEBUG=1` and `DJANGO_ALLOWED_HOSTS=*` – fine locally; confirm neither is set on any server.

## 4. Done well (keep it)

- Tenant scoping is consistent; no cross-tenant read by primary key was found. Inherited write actions are staff-only by default.
- Login links, reset and verify tokens: stored as SHA-256, single-use, short-lived; public endpoints don't reveal whether an account exists.
- 2FA: encrypted TOTP secrets, replay protection, hashed recovery codes; Basic auth is refused for 2FA users; JWT refresh rotation with blacklist.
- Impersonation: superuser-only, logged, blocked on credential paths.
- Docker socket only in `progeo-docker-agent` (no capabilities, internal network, constant-time token, fixed image/mounts/user).
- SQL is parameterised throughout; no `eval`, `pickle`, `yaml.load`, `shell=True`.
- Media view normalises paths and checks with realpath; `/protected-media/` is `internal`.
- Secrets are not in images; env files are mounted read-only; secrets and keys are git-ignored.
- Backups: OpenPGP-encrypted transfer, pinned SSH host key, documented restore.
- nginx: TLS 1.2+, HSTS, `server_tokens off`, scanner filter, masked tokens in the access log, `/metrics` closed, Matrix admin API closed, federation off.
- Backend image: multi-stage, no compilers or pip at runtime, Scout results documented (`docs/SECURITY.md`).
- About 45 security tests plus scoping, impersonation, OIDC, agent and firmware suites.

## 5. How to prove it

Security cannot be proven, only evidenced. Four layers of evidence, cheapest first:

**1. A regression test per finding.** No test exists today for:
`X-Forwarded-For` spoofing and 2FA guessing (A5), staff access to backups (A4),
staff acting on superusers (B4), GPRS abuse (A3), cross-project transfer
tokens (B1), session after logout (B2), upload type (B3), customer writes to
`raw_hash`/`project_id`/`device_ip` (B5). Write the failing test first, then
the fix.

**2. Automated gates in CI – a red build blocks the merge.**

| Check | Tool |
|---|---|
| Dependency CVEs | `pip-audit`, `npm audit --omit=dev` (blocking) |
| Code patterns | `bandit`, `semgrep` (Django + React rules) |
| Secrets in commits and images | `gitleaks`; `trufflehog` on the built images (would have caught A1) |
| Dockerfiles and images | `hadolint`, `docker scout` / `trivy` with a severity threshold |
| Django deployment settings | `manage.py check --deploy` with the production env |
| Provenance | SBOM + `cosign sign` in CI, `cosign verify` in `deploy.sh` |
| Running app | OWASP ZAP baseline scan against staging |

**3. Checks from the outside, on every server, repeated monthly.**

- `nmap -p-` from the internet: only 22, 80, 443 answer.
- `testssl.sh` or SSL Labs: grade A; Mozilla Observatory for the headers.
- `docker-bench-security` and `lynis` on the host.
- A restore drill of last night's backup, and a key-rotation drill.

**4. Independent confirmation – what customers and auditors accept.**

- A grey-box penetration test by an external firm once a year and after major
  changes, with this document as input; publish the summary letter.
- OWASP ASVS Level 2 as the checklist to work against.
- `/.well-known/security.txt` with a contact at progeo.com (the scanner filter
  already lets `.well-known` through).

## 6. What else to do – in order

**This week**

1. A1: check the published nginx tags, remove the `COPY`, retire the CA if leaked.
2. A2: rotate `SECRET_KEY`, `SIGNING_KEY`, superuser, Redis and Postgres passwords on every installed server; fix the generator.
3. A6: `LIMITED_ACCESS=127.0.0.1:` on every internet-facing server; confirm with `nmap`.
4. A4 + B4: backups, container control and changes to superusers → superuser-only.
5. A5: `X-Forwarded-For $remote_addr` in nginx, one trusted hop in Django, clear the counter after the 2FA step.
6. B9: remove the key and the PHP file from `media/`, rotate that device token.

**This month**

7. A3: allowlist + rate limit for the GPRS endpoint.
8. B2 + B3: end sessions on logout, `TWO_FACTOR_REQUIRED_FOR_STAFF=1` for all methods, upload type check, media as attachment, enforce the CSP.
9. A7: restricted relay keys for the reverse tunnel.
10. B7: CI on PRs with blocking gates, build/sign in CI, deploy by digest.
11. B10–B12: container, CAD sandbox and monitoring hardening.

**This quarter**

12. B1: bound, hashed transfer tokens; plan for legacy tokens.
13. B5, B6, B8: explicit serializer fields, verified e-mail change, non-superuser database role.
14. B13: host baseline in `setup_system.sh`.
15. Organisation: incident-response and secret-rotation runbook, an audit log of staff actions with alerts on failed logins and privilege changes, the first external penetration test.
