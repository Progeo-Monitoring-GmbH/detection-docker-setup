# SPEC: Node sync – a node server and its root server

Status: implemented (backend + the node's card on `/interface/`). Protocol version 1.

A **node server** (a controller on site, e.g. the Raspberry Pi `rpi-main`) keeps the project data of one
account in step with a **root server** (the central portal) and sends it its measurements. The node
registers once with a token; the root then creates a new account for it.

| Code | What |
|---|---|
| `progeo/helper/node_objects.py` | Shared by both sides: what is exchanged, payload + hash per object, writing an object from a payload |
| `progeo/helper/node_root.py` | Root side: registration, credentials, snapshot, push, files, measurements |
| `progeo/helper/node_link.py` | Node side: the link, the HTTP client, the sync run |
| `progeo/helper/node_signals.py` | Node side: a change queues a sync run |
| `progeo/v1/viewsets/node_viewset.py` | Every endpoint below `/v1/node/` |
| `progeo/v1/models/nodes.py` | `ProgeoNode` (root), `ProgeoSyncObject` (both) – migration `0101_loginpattern_progeonode_progeosyncobject` |
| `progeo/management/commands/node_servers.py` | Root: create / list / disable nodes |
| `frontend/src/main/NodeLinkPanel.tsx` | Node: registration and "Sync now" on `/interface/` |
| `progeo/tests/test_node_sync.py` | Tests of both sides |

## 1. Roles (django.env)

| Setting | Root | Node |
|---|---|---|
| `PROGEO_CONFIG_IS_ROOT_SERVER` | `1` | `0` |
| `PROGEO_CONFIG_IS_NODE_SERVER` | `0` | `1` |
| `PROGEO_CONFIG_HAS_ROOT_SERVER` | empty | the root's API address, e.g. `api.progeo.com` |
| `DEVICE_SAMPLE_BASE_URL` | empty (= `https://api.progeo.com`) | empty (= `<PROTOCOL>://<CONTROLLER_IP>`, the node's hotspot) |

- `PROGEO_CONFIG_HAS_ROOT_SERVER` without a scheme means `https://` – plain `http://` only for an IP address
  or `localhost` (a root in the own network). A full URL (`http://…`, `https://…`) is taken as it is. It is
  the address the root's `/v1/…` routes answer on.
- The root's node endpoints answer 404 unless `PROGEO_CONFIG_IS_ROOT_SERVER=1`; the node's link endpoints
  answer 404 unless `PROGEO_CONFIG_IS_NODE_SERVER=1`.
- Devices set up on a node send their samples to the node, which relays them to the root (section 4,
  measurements). They join the node's own Wi-Fi (controller hotspot, `scripts/setup_wifi.sh`), a network
  apart from the node's uplink to the router. Its address `CONTROLLER_IP` (default `192.168.161.1`) is fixed,
  whether the uplink is cable or Wi-Fi, static or DHCP (`scripts/setup_uplink_network.sh`, `UPLINK_MODE`) –
  so a node's devices default to `<PROTOCOL>://<CONTROLLER_IP>`, and device setup fills in the hotspot's SSID
  and password. That host is added to `ALLOWED_HOSTS`; `scripts/setup_local_tls.sh` puts it into the
  node's certificate.
- The node needs celery (worker + beat) for the hourly run and the run after a change. Without it only
  "Sync now" synchronizes.

## 2. Setting a node up

1. **Root:** apply migration `0101_loginpattern_progeonode_progeosyncobject`, set `PROGEO_CONFIG_IS_ROOT_SERVER=1`, restart.
2. **Root:** create the node and its one-time registration token (valid 7 days, shown once):
   `python manage.py node_servers --create --label "Controller Halle 3"`
   (or staff: `POST /v1/node/servers/ {"label": …, "valid_days"?: …}`).
3. **Node:** apply the migration, set the role settings above, restart backend and celery.
4. **Node:** as staff open `/interface/` → card **Root server** → enter the token and the **account name**
   → *Register*. Only an empty node (no location yet) can register.
5. The root creates the account (a new `Account`, name must be unused) and answers the node's credentials;
   the node stores them (`SystemConfig` row `node_link`, the secret encrypted) and runs the first sync.
6. **Root:** ProGeo staff assign users to the new account as usual. Users are not synchronized.

`python manage.py node_servers --list` shows every node with its state (pending / registered / expired /
disabled), account and when it was last seen; `--disable ID` / `--enable ID` refuse / accept a node. The
Django admin lists them read-only (`ProgeoNode`).

## 3. What is exchanged

| Kind | Fields | Known to both sides by |
|---|---|---|
| `location` | name, address data, contact, `project_id`, `project_type`, coordinates, the alarm settings (`alarm_threshold`, `alarm_priority`, …), `pe_geschaltet`, `rain_check_enabled`, `language` | a random uid |
| `lageplan` | name, offsets, scale, flips, geo reference, heat limitations and parameters, `is_active`, `position` – and its file (transferred separately, compared by SHA-256) | a random uid |
| `device` | type, hardware, version, chip id, mac (name), `project_id`, ip, interval, pull resistance, firmware bundle, sensor range | its `raw_hash` |
| `point` (measure point) | name, `sensor_order`, positions, `threshold`, `disabled`, its Lageplan and device | a random uid |
| measurements (node → root only) | times, potentials, climate / battery values, `raw_data` | the node's row id |

The uid ↔ row mapping is `ProgeoSyncObject` (on the root one set per node, on the node `node = NULL`).
Existing tables are unchanged, so nothing changes in the project databases.

**Not exchanged:** users and access rules, alarms and notifications (each side evaluates the measurements it
stores – the root raises its own alarms from the node's measurements), noise profiles, sensor mappings,
commands, `notifications_disabled`, readiness scores, merged locations.

## 4. Rules

- **Root → node, hourly** (celery beat `node-sync-hourly`, minute 23): the node asks for the account's
  state. The root answers a revision hash; if the node already has it, nothing else is transferred.
- **Node → root, right away:** saving or deleting a location, Lageplan, device or measure point, or
  storing a measurement, queues a run ~10 s later (one run for many changes). `QuerySet.update()` sends no
  signal – such a change goes with the next hourly run.
- **Changed on both sides: the root's state stays** and replaces the node's.
- **Deleting:** the node deletes Lagepläne and measure points on the root. Locations and devices are only
  deleted on the root: deleted on the node, they come back with the next run; deleted on the root, the node
  keeps them with their data but no longer shares them ("detached", listed as a problem once).
- **Project numbers come from the root.** A new location of the node keeps the number it asks for unless
  a location of another account uses it; otherwise (or without one) it gets the next free number, which the
  node takes over. A node cannot change the number afterwards.
- **Devices:** a node can only add devices the root does not know yet, or that already belong to its
  account. Anything else is refused (`device_taken`) – assign the device on the root.
- **Measurements:** every measurement of a shared device is sent once, oldest first, in batches of 200;
  each device remembers how far it got (`ProgeoSyncObject.meta.measurement_cursor`). The root stores them
  as new rows with the node's measurement time and `raw_data.forwarded_from = {"node", "id"}` and evaluates
  them for alarms. While a node is registered, `scan_devices` no longer uses the legacy unauthenticated
  `/v1/device/forward/measurement/`.
- A run never raises: its result (counts, problems, or the error) is stored with the link and shown on
  `/interface/`. After a problem the next run compares everything again.

## 5. Endpoints (`/v1/node/`)

Node requests authenticate with `Authorization: Node <node uid>:<secret>`. A body may carry
`"version"`; a version newer than the root's is refused (`code: "version"`). Failures answer
`{"success": false, "reason", "code"}`.

| Endpoint | Who | What |
|---|---|---|
| `POST register/` | anyone with a token (20 tries/hour per address) | `{"token", "account_name", "info"?}` → `{"node", "secret", "account": {"name", "raw_hash"}}`. Codes: `token_invalid`, `token_used`, `token_expired`, `account_exists`, `account_name_missing`, `account_name_too_long` |
| `GET sync/?revision=` | node | `{"revision", "changed": false}` or `{"revision", "changed": true, "objects": [{"kind", "uid", "hash", "data"}]}` (parents first) |
| `POST sync/push/` | node | `{"objects": [{"kind", "uid", "base", "data"} \| {"kind", "uid", "base", "deleted": true}]}` → one result per object, see below |
| `GET sync/file/<uid>/` | node | the Lageplan's file |
| `POST sync/file/<uid>/` | node | multipart `file` + `ext` → the plan's new `{"hash", "data"}` (images and PDF, ≤ 50 MB) |
| `POST sync/measurements/` | node | `{"measurements": [...]}` (≤ 500) → per measurement `stored`, `duplicate`, `unknown_device` or `invalid` |
| `GET` / `POST servers/` | root staff | list the nodes / create one (`{"label", "valid_days"?}` → the token, once) |
| `POST servers/<id>/disable/`, `…/enable/` | root staff | refuse / accept a node |
| `GET link/` | node staff | the link: `is_node_server`, `root_server`, `linked`, `can_register`, `locations`, `account_name`, `registered_at`, `last_sync` |
| `POST link/register/` | node staff | `{"token", "account_name"}` – registers with the root and runs the first sync |
| `POST link/sync/` | node staff | runs the sync now (409: another run is in progress, 502: the run failed) |

`base` is the hash the node last got from the root for the object (none for a new one). Push results:

| `status` | Meaning |
|---|---|
| `applied` | stored. `hash`: the root's new hash; `data`: only if the root stored something else (its project number); `needs_file`: the Lageplan's file must follow |
| `deleted` | deleted on the root |
| `conflict` | the root's state changed since `base` – it stays; `hash` + `data` are that state |
| `gone` | the root no longer has the object |
| `refused` | not taken, with `code` + `reason` (`root_only`, `device_taken`, `missing_parent`, `other_project`, `file_type`, `invalid`) |

## 6. Security

- The registration token and the node's secret are random (256 bit); the root stores only their SHA-256.
  The token works once and expires; the secret is handed out once, at registration.
- A node reaches only its own account: every request is answered from the objects of `node.account`.
- The node stores its secret encrypted (`helper/config_secrets.py`; `rotate_encryption_keys` covers it) and
  sends it to the configured root only (no redirects are followed).
- A disabled node is refused at once. There is no "unlink" on the node: to move a node, disable it on the
  root and delete the node's `SystemConfig` row `node_link`.

## 7. Limits / not built

- No page for the root's node list and tokens in the frontend (command, staff API, admin).
- A location that moved to another project database on one side (`PROJECT_DB_SPLIT`, a changed project
  number) is refused with `other_project` – move it on the root.
- Measurements that already exist on the node when it gets a device from the root are sent too (all of
  them, once).
