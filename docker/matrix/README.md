# ProGeo chat: Matrix server (compose profile `messenger`)

Our own Matrix server on `matrix.progeo.com`. **Every portal user can use it with their ProGeo
login**: the chat apps sign in through the portal, and the account (`@<name>:matrix.progeo.com`) is
created on the first login. The setup dialog (notifications tab) shows a QR code that opens Element X
with our server preset.

The backend sends Matrix notifications through a bot account. **Signal notifications go through
Matrix too**: a Signal bridge linked to ProGeo's Signal number. WhatsApp stays on Meta's official
Cloud API (a bridge would use a normal WhatsApp account, and automated messages to non-contacts get
numbers banned).

| Container | Purpose |
| --- | --- |
| `progeo-matrix` | Synapse, the homeserver. `entrypoint.sh` writes `homeserver.yaml` from `.env` on every start. |
| `progeo-mas` | Matrix Authentication Service on `MATRIX_AUTH_DOMAIN`: logins and accounts. Its only login is the portal (OpenID Connect, `progeo/oidc.py`); it has no passwords of its own. |
| `progeo-matrix-db` | Postgres for Synapse and MAS (C collation), only in the internal `matrix_db_net`. |
| `progeo-signal-bridge` | mautrix-signal. Its only user is the bot, linked to ProGeo's Signal number. |
| `progeo-matrix-init`, `progeo-signal-bridge-init` | One-shot, before the others on every `docker compose up`: MAS's config, signing key and database (`mas_init.py`), the bridge's config and appservice registration (`signal_bridge_init.sh`). |

## Setup dialog and QR code login (recommended)

The notifications tab of an object shows a banner offering ProGeo Chat
([MatrixPromoBanner.tsx](../../frontend/src/main/MatrixPromoBanner.tsx)), for now only to staff (not
while viewing as a normal user); it can be dismissed. This limits the offer in the portal, not the
chat login: customers who use the chat already keep it, and the server accepts every active portal
user (`may_use_matrix`).
See also [docs/notifications.md](../../docs/notifications.md). The banner opens the dialog "ProGeo Chat einrichten" ([MatrixSetupModal.tsx](../../frontend/src/main/MatrixSetupModal.tsx)). It
has three animated steps:

1. **Install Element X:** store buttons, and a QR code with the provisioning link without a login hint.
2. **Scan & sign in, without a password:**
   - The dialog requests a **one-time login code** (`POST /v1/user/matrix/qr/`). The QR code holds
     the Element X provisioning link with `login_hint=progeo-qr:<token>`.
   - Element X passes the hint to MAS, and MAS forwards it to `/auth/oidc/authorize/`
     (`forward_login_hint: true`).
   - There the token stands in for the portal session ([progeo/oidc.py](../../progeo/oidc.py)), only
     for this one authorization of the chat client. The phone gets no portal session.
   - The token is a `LoginLink` with purpose `matrix`: only its SHA-256 is stored, it works once, it
     is valid for `MATRIX_QR_LOGIN_MINUTES` (10), and a new code revokes the old one.
   - It was shown in a portal session that already passed 2FA, so it needs no second factor itself.
   - An expired code lands on the normal portal login, which ignores the token as a user name.
3. **Test message:** the bot writes to the new account (`POST /v1/user/matrix/test/`, at most once a
   minute). The first message arrives as an invitation the user accepts. Then **"use the chat for
   notifications"** (`POST /v1/user/matrix/primary/`) sets Matrix as the user's messenger and switches
   the messenger channel on for every location the user gets alarm or offline notifications for. The
   mail channel stays on.

The dialog notices the app login by itself (it polls `/v1/user/matrix/`).

**Mein Konto** has a permanent button to the same dialog
([MatrixChatSection.tsx](../../frontend/src/main/MatrixChatSection.tsx)): the banner is gone once it was
dismissed or the chat is the primary channel, but a new phone needs a login code then, too. It has
the banner's audience (staff); for users of the chat the dialog opens at step 2, the login code.

The animations are rendered by
[scripts/tutorial/render_matrix_tutorial.py](../../scripts/tutorial/render_matrix_tutorial.py)
(OpenCV + ffmpeg, low-poly, no text, so the same clips work in every language) into
`frontend/public/assets/tutorial/`. Run it with `--preview` to iterate on the look in seconds.

**Security trade-off:** whoever photographs the QR code within its validity can sign in to the chat
as that user, but not to the portal. That is why codes are short-lived, single-use and replaced on
every refresh. The token is visible in the MAS and nginx access logs (query string), but it is
already used up by the time anyone could read it there.

## How a login works (manual, other apps)

1. The user scans a QR code (setup dialog), one per app:
   - **Element X:** Element's provisioning link
     (`https://mobile.element.io/element?account_provider=matrix.progeo.com&login_hint=<name>`). It
     opens the app, or its store page, with our server preset.
   - **FluffyChat:** its download page (`https://fluffychat.im/`). FluffyChat has no such link, so
     the user enters `matrix.progeo.com` as server in the app.
2. Element asks MAS, and MAS asks the portal (`/auth/oidc/authorize/`).
3. Without a portal session, the portal's login page comes first: password, then 2FA if the user has
   it. The name is filled in from the link. Pattern, scanned login QR
   code and mailed login link work too: they create no portal session, so the page fetches a one-time
   login code (as in the QR code) and continues with it. The mailed link has to be opened in the same
   browser, within MAS's 10 minutes - otherwise it only opens the portal.
4. The portal returns the user to MAS. On the first login MAS creates the account; the name comes
   from `matrix_localpart()`: the username, or a cleaned-up version of it with a `=<id>` suffix.
5. Back in the app. The portal notes the login (`UserProfile.matrix_connected_at`, set when it hands
   MAS the token), and the setup dialog, which polls while the QR code is shown, confirms the connection.

The public demo user and users with a pending access request get no chat.

## What is public

| Path | Public | Why |
| --- | --- | --- |
| `matrix.progeo.com/_matrix/client/…` | yes | The client API. `/_matrix/client/versions` answers without a login on every Matrix server. Everything else needs a token. |
| `…/login`, `…/logout`, `…/refresh`, `…/register` | rate limited | 10 per minute and address. Login, logout and refresh go to MAS; registration is closed. |
| `matrix.progeo.com/.well-known/matrix/client` | yes | Names the homeserver and MAS. |
| `auth.matrix.progeo.com/…` | yes | MAS's login pages and OAuth endpoints. |
| `dashboard.progeo.com/auth/oidc/…` | yes | The portal as OpenID Connect provider, with a single client (MAS). The application management pages are not routed. |
| federation, `/_matrix/key/…`, `/.well-known/matrix/server` | only with `MATRIX_FEDERATION=1` | Off by default: only `@name:matrix.progeo.com` accounts. |
| `/_synapse/admin/…`, `/_synapse/client/…`, `/_matrix/media/…` | no | Admin work runs inside the containers. Media go through the authenticated client API. |
| the bridge (`progeo-signal-bridge:29328`) | no | Only Synapse and the backend reach it, with a shared secret. Only the bot may use it. |

Synapse itself has no guests, no identity-server lookups, no public room list, no aliases, no link
previews, no dynamic thumbnails and no metrics. Profiles and the user directory are only visible to
users who share a room. All containers run with `no-new-privileges` and only the capabilities they
need to switch to their own user. MAS needs none.

Messages of the bot are **not end-to-end encrypted** (the server can read them). Users' own chats in
Element are encrypted.

## Setup

1. **DNS:** two CNAMEs to the host the other names already point to:

   ```text
   matrix.progeo.com.        3600   IN   CNAME   api.progeo.com.
   auth.matrix.progeo.com.   3600   IN   CNAME   api.progeo.com.
   ```

2. **Certificate:** all server blocks share one certificate. Add both names, and put the
   certificate's current first domain first (`sudo certbot certificates`):

   ```sh
   sudo bash scripts/setup_certbot.sh admin@progeo.com api.progeo.com dashboard.progeo.com \
       matrix.progeo.com auth.matrix.progeo.com
   ```

3. **Portal signing key** (OpenID Connect), readable by the backend's user (`DOCKER_UID` /
   `DOCKER_GID` of `.env`, i.e. the host user `progeo`):

   ```sh
   openssl genrsa -out secrets/oidc/private.pem 4096
   sudo chown "$(id -u progeo):$(id -g progeo)" secrets/oidc/private.pem
   chmod 600 secrets/oidc/private.pem
   ```

   The backend reads it from `/etc/progeo/oidc/private.pem`. If it can't, the chat login is off,
   `/auth/oidc/…` answers 404 and the backend logs `the signing key … can't be read`.

4. **`.env`** (see `.env.template`, section Messenger):
   - `MATRIX_DOMAIN=matrix.progeo.com` and `MATRIX_AUTH_DOMAIN=auth.matrix.progeo.com`
   - `PORTAL_OIDC_ISSUER=https://dashboard.progeo.com/auth/oidc`
   - every secret generated with `openssl rand -hex 32`. Never change `MATRIX_MAS_ENCRYPTION` after
     the first start: it encrypts data in MAS's database.
   - `messenger` added to `COMPOSE_PROFILES`.

   `MATRIX_DOMAIN` becomes part of every Matrix ID. Never change it once users exist.

5. **Start:** `docker compose up -d`, then `docker compose up -d --force-recreate progeo-nginx
   progeo-backend` (both read the new variables only at start).

6. **Register MAS at the portal** (after `migrate`, once and whenever the secret changes):
   `docker compose exec progeo-backend python manage.py matrix_oidc_client`

7. **Bot account for the backend:**

   ```sh
   docker compose exec progeo-mas mas-cli manage register-user --config /mas/config.yaml --yes progeo-bot
   docker compose exec progeo-mas mas-cli manage issue-compatibility-token --config /mas/config.yaml progeo-bot
   ```

   Enter the token (`mct_…`) under Schnittstelle → Matrix. The homeserver stays
   `http://progeo-matrix:8008`: the backend talks to the container directly.

8. **Link ProGeo's Signal number:** Schnittstelle → Signal → "Link Signal number". Scan the QR code
   with ProGeo's phone in Signal (Settings → Linked devices → Link new device).

MAS calls the portal at `PORTAL_OIDC_ISSUER` server to server: OpenID configuration, signing keys,
token exchange. Inside Docker, nginx also answers to `PORTAL_OIDC_HOST` (default
`dashboard.progeo.com`), so these calls stay on the Docker network instead of going out to the
internet and back. That detour fails with `Network is unreachable` when the name has an IPv6 address
but Docker has no IPv6 route.

### Coming from the first setup (Synapse with its own passwords)

Accounts created with `register_new_matrix_user` don't exist in MAS. With only test accounts, start
over: `docker compose down`, `docker volume rm detection-docker-setup_matrix_data
detection-docker-setup_matrix_db_data`, then the setup above. `MATRIX_REGISTRATION_SECRET` is no
longer used.

## Deleting or deactivating accounts

The chat account follows its portal user, through MAS's admin API. The portal's admin client uses
`MATRIX_MAS_ADMIN_SECRET`, and the API listens on `progeo-mas:8081`, which nginx never proxies.

| In the portal | In the chat |
| --- | --- |
| user deleted | account deactivated, and its content erased (GDPR) |
| user deactivated (`is_active` off, e.g. a rejected access request) | account deactivated; it can't sign in, its sessions end |
| user reactivated | account reactivated; it was removed from its rooms, so the bot opens a new chat with the next notification |

The portal finds the account by the **ID of the portal user** (MAS's link to its login), not by the
name. A Matrix account can't be renamed: after a change of the username the user keeps the old
`@<name>`, and the portal goes on using that one for messages.

By hand:

```sh
docker compose exec progeo-mas mas-cli manage lock-user --config /mas/config.yaml --deactivate <name>
docker compose exec progeo-mas mas-cli manage unlock-user --config /mas/config.yaml --reactivate <name>
```

Matrix never gives an ID out again. A deleted user's name (`@<name>:matrix.progeo.com`) stays taken,
so a new portal user with the same username can't get a chat account. Give them another username.

## Backups

The volumes `matrix_data` (Synapse's signing key, media), `matrix_db_data` (Synapse and MAS),
`mas_data` (MAS config and signing key) and `signal_bridge_data` (the bridge's Signal session) are
**not** part of the ProGeo backups. Without `signal_bridge_data` the Signal number has to be linked
again.
