# scripts

Helper scripts for installing, operating and developing the ProGeo detection
stack. Unless noted otherwise, run them from the repository root.

Scripts marked **root** must be run with `sudo`. They target Debian/Ubuntu
or Raspberry Pi OS.

## Installation & system setup

| Script | Purpose |
| --- | --- |
| `install.sh` | One-line installer: clones the repo into the current (empty) directory and runs `setup_system.sh`. It does not start the containers; it prints the `finalize-install.sh` command to run after editing `.env` / `django.env`. **root** |
| `finalize-install.sh` | Second installation step: builds and starts all containers once `.env` / `django.env` have been edited. **root** |
| `deploy.sh` | Deploys the checked-out code with minimal downtime. It builds the images and runs the migrations and syncs with the new image while the old containers keep serving, then recreates the changed containers, waits for the backend and follows its log. If the migrations fail, nothing is restarted. Only one deploy runs at a time (lock `logs/deploy/.lock`); output is also written to `logs/deploy/deploy.log`. The folder is created on the first deploy - if `logs/` belongs to root and `sudo` needs a password, the script stops and prints the one-time command. Migrations must stay compatible with the old code. |
| `rotate_secrets.sh` | After a leak: rotates the server's own secrets (`SECRET_KEY`, JWT `SIGNING_KEY`, the 2FA and device-command encryption keys, Postgres/Redis passwords, superuser, metrics/Flower/Grafana passwords). Re-encrypts the stored 2FA keys and device commands (`manage.py rotate_encryption_keys`), logs every user out, keeps the devices' upload tokens. Without options a dry run (names only); `--apply` rotates (a few minutes downtime, backup in `secrets/rotation/<time>/`); `--rollback <dir>` goes back. Never prints a secret. Third-party keys (Airtable, mail, SMS, WhatsApp, Matrix) are listed to renew by hand. Takes the deploy lock; needs the current code deployed. |
| `setup_system.sh` | Installs Docker, Docker Compose and Git, creates the `progeo` user, adds it and the sudo user to the `docker` group (`progeo` also to `sudo`), enables UFW (ports 22/80/443), and creates `.env` / `django.env` from their templates. Every `~` in those files is replaced with a random character (ASCII, from `/dev/urandom`). On a machine without `/etc/docker/daemon.json` it raises Docker's build cache limit to a third of the disk (5 to 30 GB, `builder.gc.defaultKeepStorage`) - the default, about a tenth of the disk, is less than one full build needs, so every deploy on a small device installed and compiled everything again. It also sets Docker's `default-address-pools` to `198.18.0.0/15` (/24 networks) unless `daemon.json` already sets pools: by default Docker's networks take `172.17-31.x.x/16`, and a site network or DNS server in that range (static uplink, `setup_uplink_network.sh`) was then routed into a Docker bridge. Existing networks keep their subnets until `docker compose down && docker compose up -d`. **root** |
| `install_git_docker_windows.bat` | Windows Server equivalent: enables WSL2, installs Git and Docker Desktop, and clones the repo. Run as Administrator; a reboot is needed afterwards. |
| `setup_buildx.sh` | Purges Docker completely and reinstalls it with the Buildx and Compose plugins, then rebuilds all images. **Deletes all containers, images and volumes.** It offers a database backup first. **root** |

```bash
# Fresh machine (run inside an empty directory)
curl -fsSL https://raw.githubusercontent.com/Progeo-Monitoring-GmbH/detection-docker-setup/main/scripts/install.sh | sudo bash

# Other branch
curl -fsSL .../scripts/install.sh | sudo BRANCH=dev bash

# After editing .env / django.env: build and start the containers
sudo bash scripts/finalize-install.sh

# Live server: deploy the checked-out code (replaces build + up -d + tail)
bash scripts/deploy.sh
bash scripts/deploy.sh --no-follow   # without following the backend log

# Already cloned: only prepare the system
sudo bash scripts/setup_system.sh
```

```bat
:: Windows Server, from an elevated prompt
scripts\install_git_docker_windows.bat C:\Progeo\code
```

## Networking (Raspberry Pi controller)

| Script | Purpose |
| --- | --- |
| `setup_wifi.sh` | The controller hotspot (hostapd + dnsmasq): the Pi's own Wi-Fi for the controllers, apart from the uplink, on the fixed address `CONTROLLER_IP` (default 192.168.161.1). With a cable uplink it uses `wlan0`; with a Wi-Fi uplink (`UPLINK_INTERFACE=wlan0`) a virtual `uap0` on the same chip, on the uplink's channel (a timer follows channel changes). The SSID, password, country and IP come from `.env` (`CONTROLLER_*`). Credentials saved from the dashboard (`media/setup/controller_wifi.env`) take precedence, and a systemd path unit reapplies them whenever they change. Refuses a hotspot network that overlaps the uplink's. `--repo DIR` runs it from outside the checkout. **root** |
| `setup_uplink_network.sh` | The uplink to the router, by cable or Wi-Fi (`UPLINK_INTERFACE`, `UPLINK_WIFI_*`). `UPLINK_MODE`: `auto` = DHCP while it is **valid**, otherwise the static address from `.env` (`UPLINK_STATIC_*`). Valid means the lease gives internet access (the router with mobile data is there and online; ping to `UPLINK_INTERNET_TARGETS`, default 1.1.1.1 / 8.8.8.8, or an HTTP check). A lease without internet, such as from a DHCP server of the site's own network, is left for the static address after two failed checks; from the static address a DHCP server is tried again after 5, 10, 20, 40 and then every 60 minutes (each try takes the static address away for about 20 s; a server that had internet before is tried at every check). `dhcp` = DHCP only; `static` = the static address only, DHCP is never used; empty = `auto` when `UPLINK_STATIC_IP` is set, otherwise `dhcp`. With dhcpcd (Bullseye) a lease is used as long as a DHCP server answers: the validity check needs NetworkManager. The static address is one per device: the script and NetworkManager refuse an address another device already answers for. Without `UPLINK_STATIC_DNS` the gateway and public resolvers are used. **Test of the static address:** after the setup and every 5 minutes (timer, modes `static` and `auto`) the script checks whether the interface really holds the address, whether another device answers for it and whether the gateway answers, and brings a lost address back. Every test writes `logs/uplink/check_<time>.log` (`latest.log` = newest, one line per test in `history.log`; on a change also `uplink_check.txt` on the boot partition). `--verify` runs the test alone (exit 0 = address active, 1 = requested but not active, 2 = none requested / DHCP lease in mode `auto`). `.env` is read as data, not as a shell script (also by `setup_wifi.sh` and `network_report.sh`). Run it before `setup_wifi.sh` when the uplink is Wi-Fi. **Docker:** the setup refuses a static network or DNS server that overlaps a Docker network (fix: `setup_system.sh` address pools, then recreate the networks; `monitoring_net` via `MONITORING_SUBNET`), and every test logs such an overlap as `WARN`. Docker's DNS keeps the servers a container started with, so when the host's DNS servers change (DHCP <-> static, reboot into another network) the setup and the timer restart the checkout's running containers (state in `/var/lib/progeo-uplink/docker-dns`). Supports NetworkManager and dhcpcd (cable only). **root** |
| `dhcp_probe.py` | Sends one DHCPDISCOVER and reports whether a server offers an address, without taking a lease. Used by `setup_uplink_network.sh --check`. Exit codes: 0 = offer, 1 = no offer, 2 = error. **root** |
| `ip_change_logger.sh` | Appends a line to `logs/backend/IP.txt` each time the uplink IP changes, including an internet connectivity check. Can be installed as a systemd service. |
| `network_report.sh` | Writes a network diagnostics report for the network admin: findings first (link, DHCP, IP conflict, gateway, DNS registration of the hostname, mDNS/LLMNR, firewall, switch port via LLDP/CDP), then the raw command output. Saved to `logs/network_report/latest.txt` and copied to the boot partition (`network_report.txt`). `--install` runs it 3 min after every boot. **root** |
| `setup_reverse_ssh_shell.sh` | Sets up a persistent reverse SSH tunnel (autossh + systemd), so the device stays reachable behind NAT. **root** |

```bash
sudo bash scripts/setup_wifi.sh

sudo bash scripts/setup_uplink_network.sh              # configure and apply
sudo bash scripts/setup_uplink_network.sh --verify     # test only: is the static address active? (logs/uplink/latest.log)
sudo bash scripts/setup_uplink_network.sh --check      # the timer's run: test, bring the address back; auto: DHCP while it gives internet
sudo bash scripts/setup_uplink_network.sh --uninstall  # plain DHCP again

sudo python3 scripts/dhcp_probe.py eth0 10             # interface, timeout in seconds

bash scripts/ip_change_logger.sh --once                # log the current state once
sudo bash scripts/ip_change_logger.sh --install        # run as a service at boot

sudo bash scripts/network_report.sh                    # write a report now (~2 min)
sudo bash scripts/network_report.sh --install          # write one after every boot

sudo bash scripts/setup_reverse_ssh_shell.sh \
  --server ubuntu@example.com --remote-port 22022 --install-key
```

## Touch display (Raspberry Pi controller)

| Script | Purpose |
| --- | --- |
| `setup_kiosk.sh` | Kiosk mode for a controller with a touchscreen: at login Chromium opens the portal in fullscreen mode, without the browser bar. Holding one finger in each of the four screen corners for 2 seconds leaves fullscreen (browser bar and desktop are reachable again); the same gesture switches it back on. While no keyboard is plugged in, an on-screen keyboard (Onboard, in the system's keyboard layout) appears when a text field gets the focus. The address defaults to `FRONTEND_URL` from `.env` (this machine's own portal - its names from `DNS_FRONT_NAMES` / `DNS_BACK_NAMES` are then added to `/etc/hosts` unless they already resolve) and is stored in `/etc/progeo-kiosk.conf`. From the start of the session the logo (`frontend/public/assets/progeo-logo.png`) covers the desktop and the starting browser; it goes away once the portal's page is shown. While the portal is still starting, the browser behind it is on Chromium's error page and is reloaded as soon as the portal answers - the logo stays for at most 5 minutes, and the four-corner gesture removes it at once. Needs a desktop session on X11 with autologin; installs `wmctrl`, `xdotool` and `onboard`, and sets Onboard's defaults in `/etc/dconf/db/local.d/50-progeo-kiosk`. `--uninstall` removes it. **root** |
| `kiosk_session.sh` | What runs in the desktop session, installed as `/usr/local/bin/progeo-kiosk` and started at login: the browser (no option), the start-up screen (`--splash`, also run from `/etc/X11/Xsession.d/95progeo-kiosk-splash` so it is there before the desktop), the gesture (`--gesture`) and the on-screen keyboard (`--keyboard`, which stops Onboard while a keyboard is plugged in and restarts it should it end). `--toggle-fullscreen` leaves or re-enters fullscreen by hand. |
| `kiosk_gesture.py` | The four-corner gesture (`/usr/local/bin/progeo-kiosk-gesture`). Reads the touch events from the kernel and runs a command; `--hold` and `--corner` change the hold time (2 s) and the corner size (a third of the width and height). Further touches do not disturb it, and a corner may lose contact for a moment. When three or more fingers rest without making the gesture, it logs their positions once (`~/.cache/lxsession/LXDE/run.log`: "fingers rest without the gesture") - the place to look when the gesture does nothing. |
| `kiosk_keyboard.py` | Starts Onboard (`/usr/local/bin/progeo-kiosk-keyboard`) with a fix for Onboard 1.4.1 on Python 3.13, where the keys `.`, `@` and most symbols type nothing. |
| `kiosk_keyboard_layout.py` | Builds the on-screen keyboard's layout at installation (`/usr/local/share/progeo-kiosk/onboard/ProGeo-Kiosk.onboard`): Onboard's "Phone" layout with a close key ("X") at the right end of the bottom row on every layer - the stock layout only closes by holding Return. If Onboard's files look different (another version), the plain Phone layout stays. |
| `kiosk_splash.py` | The start-up screen (`/usr/local/bin/progeo-kiosk-splash`): a fullscreen window with the logo on the login page's background colour that stays above all other windows. `--background`, `--width` and `--max-seconds` change the colour, the logo's size and the time after which it closes by itself. |

```bash
sudo bash scripts/setup_kiosk.sh                                    # portal of this machine
sudo bash scripts/setup_kiosk.sh --url https://dashboard.progeo.com
sudo bash scripts/setup_kiosk.sh --uninstall
```

## TLS / domains

| Script | Purpose |
| --- | --- |
| `setup_certbot.sh` | Requests Let's Encrypt certificates (webroot challenge), reloads `progeo-nginx` and installs a daily renewal cron job. A deploy hook (`/etc/letsencrypt/renewal-hooks/deploy/`) reloads nginx after every renewal, including those by the snap's own timer. The certificate lands in `/etc/letsencrypt/live/<first domain>`, which is the `CERT_PATH` for `.env`. **root** |
| `setup_local_tls.sh` | HTTPS without a public certificate, for a machine that serves its own portal (a controller with a touch display, a closed network): creates a private CA in `/etc/progeo-local-ca`, issues `progeo-local.crt` / `.key` in `CERT_LOCAL` for the names in `.env` (plus `localhost`, the host name and names or IPv4 addresses given as arguments), makes the system and Chromium (policy, every user) trust the CA, sets `ENABLE_SSL=true` and the `CERT_*` values in `.env`, recreates `progeo-nginx` and installs a monthly renewal job. `--renew` renews only when due, `--uninstall` removes CA, trust and job. See [docker/nginx/ssl/README.md](../docker/nginx/ssl/README.md). **root** |
| `check_https_local.ps1` | Windows dev check for local HTTPS. For every domain in `DNS_BACK_NAMES` / `DNS_FRONT_NAMES` it verifies the hosts-file entry, the nginx container, the TLS handshake, certificate expiry, SAN and Windows trust, and whether Firefox trusts the Windows certificate store (needed for a local CA). |
| `subdomain_audit.py` | Checks DNS and HTTP(S) for each progeo.com subdomain and classifies it as ACTIVE, DEAD or SUSPICIOUS, which makes unused subdomains easy to spot. |

```bash
sudo bash scripts/setup_certbot.sh admin@progeo.com portal.progeo.com api.progeo.com

python scripts/subdomain_audit.py --json report.json --timeout 8 --workers 12
```

```powershell
.\scripts\check_https_local.ps1 -EnvFile .env -Port 443 -VerboseChecks
```

## Building & publishing images

| Script | Purpose |
| --- | --- |
| `build_push_images.sh` / `.ps1` | Builds, tags, signs (Docker Content Trust) and pushes the images to `progeomonitoring/detection-docker-setup:<service>-<VERSION>`. `VERSION` defaults to today's date. |
| `build_cad_factory_resilient.sh` | Builds the `progeo-cad_factory` image in the background, so the build survives an SSH disconnect. |

```bash
VERSION=1.0.0 ./scripts/build_push_images.sh
INCLUDE_CAD_FACTORY=1 ./scripts/build_push_images.sh
DOCKER_USERNAME=progeo DOCKER_PASSWORD="$TOKEN" ./scripts/build_push_images.sh   # non-interactive

bash scripts/build_cad_factory_resilient.sh start   # then: status | logs | stop
```

```powershell
$env:VERSION = '1.0.0'; .\scripts\build_push_images.ps1
```

If 2FA is enabled on the Docker Hub account, use a personal access token
as the password.

## Maintenance

| Script | Purpose |
| --- | --- |
| `cleanup_media_backup.sh` | Keeps only the newest N `*.psql` backups per database in `media/backup` (default 10) and deletes the rest along with their `.metadata` files. |
| `reclaim_docker_space.sh` | Prunes stopped containers, networks, build cache and dangling images, and cleans apt caches, `/tmp`, old journals and trash. Volumes are only removed with `--volumes`. **root** |
| `monthly_security_check.sh` | Monthly external, non-destructive security check of our own deployment ([docs/todo/SECURITY_AUDIT.md](../docs/todo/SECURITY_AUDIT.md) section 5): safe GETs and TLS handshakes that confirm the defences still block common attack shapes. Never exploits anything. |
| `setup_monitoring_db_user.sh` | Creates (or re-passwords) the read-only PostgreSQL role of `progeo-postgres-exporter` (`POSTGRES_MONITOR_USER`, member of `pg_monitor` only) and enables `pg_stat_statements`. `progeo-monitoring-db-init` creates the role on every `docker compose up`; this script is needed once for `pg_stat_statements`. |

```bash
bash scripts/cleanup_media_backup.sh --keep=5 --dry-run   # preview first
bash scripts/cleanup_media_backup.sh --keep=5

sudo bash scripts/reclaim_docker_space.sh                 # safe default
sudo bash scripts/reclaim_docker_space.sh --all-images --volumes
```

## Development

| Script | Purpose |
| --- | --- |
| `run_pytest_unit_tests.sh` / `.bat` | Activates `venv` and runs pytest with `progeo.tests.settings`. Any arguments are passed through to pytest. |
| `pytest_selector.py` / `.bat` | Interactive test picker: choose files, classes or single tests with the arrow keys and space, then run them. Needs `prompt_toolkit`. |
| `run_celery.bat` | Starts a local Celery worker (Windows). Run it from inside `scripts/`. |
| `tutorial/render_matrix_tutorial.py` | Renders the low-poly animations of the "ProGeo Chat einrichten" dialog (install, scan, test message) with OpenCV and encodes them with ffmpeg: WebM, MP4 and a PNG poster per step, into `frontend/public/assets/tutorial/`. `--preview` writes only a contact sheet per step, with no ffmpeg needed, so you can iterate quickly. `--step N` renders one clip, `--size` / `--fps` change the output. Needs the backend's venv (numpy, opencv) and `ffmpeg` on the PATH. The clips contain no text, so they work in every portal language. |

```bash
bash scripts/run_pytest_unit_tests.sh progeo/tests/test_device_lorawan.py -x
python scripts/pytest_selector.py
```

```bat
scripts\run_pytest_unit_tests.bat -k lorawan
cd scripts && run_celery.bat
```

The unit tests need the Postgres container on port 5435 (see `.env`).

The backend image includes `setup.cfg` and `conftest.py`, so pytest can load
`progeo.tests.settings` and the shared fixtures when run from the project root.
After rebuilding and recreating the backend, run e.g.
`docker exec -it progeo-backend pytest progeo/tests/test_access_scoping_api.py`.
The test settings use the `unit_tests` and `unit_tests_demo` databases and the
`unit_tests_project_` prefix on the configured Postgres server; ensure those
test databases are available and do not contain production data. The suite
seeds and migrates them and some tests create or modify additional test
databases. Test reports are written inside the container unless mounted.

With coverage enabled, pytest writes the detailed HTML report to
`coverage_html_report/index.html`.

To run the CAD reader tests on the host as well, install the optional test
dependencies with `python -m pip install -r requirements-cad-test.txt`. The
production CAD container builds its patched ezdwg separately; the host wheel
does not validate that patch.

### Selecting tests

Each test module has a functional-area marker: `access`, `alarms`, `backups`,
`databases`, `demo`, `devices`, `exports`, `integrations`, `locations`,
`measurements`, `notifications` or `operations`. The area mapping is maintained
in `progeo/tests/pytest_selection.py`; update it when adding a test module.
The `http_client` usage marker selects tests using Django or DRF test-client
fixtures. Existing markers such as `modbus` are also available. List markers
with `pytest --markers` and combine them with pytest's marker expressions:

```bash
pytest -m alarms
pytest -m "measurements and http_client"
pytest -m "integrations or devices"
pytest --lf
```

`--lf` reruns failures recorded by pytest in `.pytest_cache` (including setup
and collection errors). With no recorded failures pytest normally runs all
tests; use `--last-failed-no-failures=none` to run none instead.

To additionally rerun **explicit downstream dependents**, declare exact pytest
node IDs on the dependent tests:

```python
@pytest.mark.depends_on("progeo/tests/test_example.py::test_prerequisite")
def test_dependent():
    ...
```

Then run `pytest --failed-dependents`. It selects the cached failures and
transitive downstream dependents; tests with no such declarations stay
independent. The marker is only a selection relationship: it does not order
tests, run prerequisites of a failed dependent, or skip a dependent when a
prerequisite fails. Parameterized cases need their exact collected node IDs
(`pytest --collect-only -q`). A failed collection selects that whole module.
Run from the repository root with the full suite collected for a complete graph;
paths, `-m` and `-k` can narrow the result and exclude a failure or dependent.
The option reports an error if no cached failure is collected, and cannot be
combined with `--lf` or `--ff`.

Pytest's `setup.cfg` registers markers and default options but does not define
command aliases. Use these pytest options directly, the argument-forwarding
scripts above, or aliases in your shell.
