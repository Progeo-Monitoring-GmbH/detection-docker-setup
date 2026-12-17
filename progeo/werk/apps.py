from django.apps import AppConfig


class WerkConfig(AppConfig):
    """ProGeo's factory (Werk): the dm sensors' factory values and site
    measurements (manuSensor app) and the digital production record - data
    linked with Airtable, kept in "default" only (never in a project
    database, the template or the demo - progeo/router.py)."""

    name = "progeo.werk"
    label = "werk"
    verbose_name = "Werk"
    default_auto_field = "django.db.models.AutoField"

    def ready(self):
        from corsheaders.signals import check_request_enabled

        from progeo.werk.module_uploads import cors_allowed

        # A display module's measuring page (http://192.168.4.1) uploads through
        # the phone - CORS for that one path, not in CORS_ALLOWED_ORIGINS.
        check_request_enabled.connect(cors_allowed, dispatch_uid="werk_module_uploads_cors")
