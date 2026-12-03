from django.apps import AppConfig


class FlasherConfig(AppConfig):
    """The backend of the Android app "LUA Flasher" (docs/specs/lua_flasher.md): the
    Teltonika routers it set up (with their credentials, versioned and
    encrypted), its installation reports and router backups, and the device
    profiles (device_config.lua of a microBOX, config.py of an M5Stack).
    ProGeo's own data - kept in "default" only (progeo/router.py). Loaded only
    with FLASHER_ENABLED (django.env)."""

    name = "progeo.flasher"
    label = "flasher"
    verbose_name = "LUA Flasher"
    default_auto_field = "django.db.models.BigAutoField"
