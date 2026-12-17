# docs

| Folder | What goes there |
| --- | --- |
| `docs/` | Reference: how the system works **now**. Keep it in step with the code. |
| [specs/](specs/) | Specifications and instructions to follow: API contracts with the apps, designs being built, guidelines for staff. |
| [todo/](todo/) | Open work: analyses, plans and audits whose actions are not done yet. |
| [archived/](archived/) | Finished plans and designs, kept as history. Not maintained; the code is the reference. |

When a todo is done, move it to `archived/` with a one-line note at the top saying what was done
and where the open rest went. Update the links in code comments (`grep -rn "docs/<name>.md"`).
`docs/superpowers/` (gitignored) holds the working plans of the superpowers plugin.

## Reference

- [ROUTES.md](ROUTES.md) - the frontend's routes.
- [location_access.md](location_access.md) - who sees an object, roles in the Rechte tab, invitations, demo users per role.
- [notifications.md](notifications.md) - staged offline/alarm notifications, links in mails, rollout, settings.
- [dragino.md](dragino.md) - Dragino NB-IoT sensors: registry, import, production list, alarms, parallel-run checks, switching off the old script.
- [mx_peel_suspicion_points.md](mx_peel_suspicion_points.md) - computed suspicion points (all products), automatic heat limitations, Lageplan resolution score.
- [migration_invites.md](migration_invites.md) - runbook of the one-time migration info mail.
- [mcp.md](mcp.md) - MCP server for colleagues' AI agents on staging: read-only tools, signed tokens, setup.
- [SECURITY.md](SECURITY.md) - how the backend base image was chosen and hardened.

## Specs

- [specs/fertigung.md](specs/fertigung.md) - digital production record dm (Werk API for the manuSensor app). Implemented.
- [specs/messmodul_lcd349.md](specs/messmodul_lcd349.md) - display measuring module ESP32S3_LCD349_Rx: configurations, flashing from the portal, upload endpoint (German). Phase 1 implemented, app (phase 2) specified.
- [specs/lua_flasher.md](specs/lua_flasher.md) - routers and profiles of the LUA Flasher app (`/v1/flasher/`). Implemented.
- [specs/node_sync.md](specs/node_sync.md) - a node server registers with its root server and keeps its account's projects in step (`/v1/node/`). Implemented.
- [specs/measure_events_nn.md](specs/measure_events_nn.md) - neural measure-event classifier; phases 0-1 built.
- [specs/measure_events_rating_guide.md](specs/measure_events_rating_guide.md) - how staff rate measure events (German).

## Todo

- [todo/SECURITY_AUDIT.md](todo/SECURITY_AUDIT.md) - security audit of 2026-11-14, with a status note of what is fixed.
- [todo/account_db_name_removal.md](todo/account_db_name_removal.md) - remove `Account.db_name`, clean `DJANGO_DATABASES`.
- [todo/domain_apps.md](todo/domain_apps.md) - step 2: real Django apps per domain; splitting `locations_viewset.py`.
- [todo/timezones.md](todo/timezones.md) - `USE_TZ = False` analysis; the `clock.py` helper and open points.
- [todo/review_call_open_items.md](todo/review_call_open_items.md) - the three open items of the review call.

## Archived

- [archived/account_db_routing.md](archived/account_db_routing.md) - removal of AccountMiddleware and `/v1/<account_id>/`.
- [archived/monitoring-platform-feedback-tasks.md](archived/monitoring-platform-feedback-tasks.md) - change requests of the review call.
- [archived/2026-11-27-mixed-device-tabs-design.md](archived/2026-11-27-mixed-device-tabs-design.md) - Leckage/Klima tabs in one object.
- [archived/2026-11-30-stoerungs-leckage-erkennung-design.md](archived/2026-11-30-stoerungs-leckage-erkennung-design.md) - measure-event scan and staff review.
