"""System checks for the deployment configuration (registered in apps.py).

They run with every management command - also `migrate` in run-server.sh on
each start - so a misconfigured server says so in its log right away.
Warnings, not errors: an error would stop the backend from starting at all.
"""
from django.conf import settings
from django.core.checks import Info, Tags, Warning, register

# Keys shorter than this are guessable (HS256 wants at least 256 bits).
MIN_KEY_LENGTH = 32


def _key_problem(value):
    """Why `value` is no usable secret key, None if it is one."""
    if not value:
        return "is empty"
    # The templates ship "~~~~": a server that copied them signs with a public key.
    if set(str(value)) <= {"~"}:
        return "is still the placeholder of django.env.template"
    if len(str(value)) < MIN_KEY_LENGTH:
        return f"is shorter than {MIN_KEY_LENGTH} characters"
    return None


@register(Tags.security, deploy=False)
def check_secret_keys(app_configs, **kwargs):
    if settings.DEBUG:
        return []
    keys = (
        ("SECRET_KEY", settings.SECRET_KEY, "progeo.W001"),
        # Signs the JWTs: whoever knows it can log in as anyone.
        ("SIGNING_KEY", getattr(settings, "SIMPLE_JWT", {}).get("SIGNING_KEY"), "progeo.W002"),
    )
    warnings = []
    for name, value, check_id in keys:
        problem = _key_problem(value)
        if problem:
            warnings.append(Warning(
                f"{name} {problem}.",
                hint=f"Set a random {name} in django.env, e.g. "
                     "python -c \"import secrets; print(secrets.token_urlsafe(64))\". "
                     "Changing SIGNING_KEY logs every user out.",
                id=check_id,
            ))
    if "*" in settings.ALLOWED_HOSTS:
        warnings.append(Warning(
            "ALLOWED_HOSTS contains '*': any Host header is accepted.",
            hint="List the server names in DJANGO_ALLOWED_HOSTS.",
            id="progeo.W010",
        ))
    return warnings


def _served_over_https():
    """A server (not a developer's machine, SERVER_ENV=local) on https (PROTOCOL)."""
    return (getattr(settings, "PROTOCOL", "") == "https"
            and (getattr(settings, "SERVER_ENV", "") or "").strip().lower() != "local")


@register(Tags.security, deploy=False)
def check_https_settings(app_configs, **kwargs):
    """The settings with unsafe defaults that matter once the portal runs on https.
    ALLOWED_HOSTS "*" is progeo.W010 (check_secret_keys)."""
    messages = []
    if _served_over_https():
        for name, check_id in (("SESSION_COOKIE_SECURE", "progeo.W011"), ("CSRF_COOKIE_SECURE", "progeo.W012")):
            if not getattr(settings, name, False):
                messages.append(Warning(
                    f"{name} is off although PROTOCOL is https: the cookie is also sent over plain http.",
                    hint=f"Remove {name}=0 from django.env (on by default with PROTOCOL=https).",
                    id=check_id,
                ))
        if not getattr(settings, "SECURE_HSTS_SECONDS", 0):
            # nginx sends the header on every https server block - only a hint.
            messages.append(Info(
                "SECURE_HSTS_SECONDS is 0: Django sends no Strict-Transport-Security header.",
                hint="Fine behind this repo's nginx, which sets it "
                     "(docker/nginx/conf.d/progeo.conf.template). Without that nginx, set "
                     "SECURE_HSTS_SECONDS in django.env.",
                id="progeo.I013",
            ))
    if (getattr(settings, "SERVER_ENV", "") or "").strip().lower() != "local":
        classes = getattr(settings, "REST_FRAMEWORK", {}).get("DEFAULT_AUTHENTICATION_CLASSES", ())
        if any(str(path).endswith(".BasicAuthentication") for path in classes):
            messages.append(Warning(
                "BasicAuthentication is a default authentication class of the API: every "
                "request may carry a plain username and password.",
                hint="Remove it from DEFAULT_AUTHENTICATION_CLASSES (progeo/drf_config.py).",
                id="progeo.W014",
            ))
    return messages


@register(Tags.security, deploy=False)
def check_backup_private_key(app_configs, **kwargs):
    """The backup key pair's private key opens every bundle on the backup server:
    on the live server (STAGING_REMOTE_HOST set) or the staging server
    (STAGING_AUTO_IMPORT) a compromise of that host exposes every backup."""
    if getattr(settings, "STAGING_REMOTE_HOST", ""):
        role = "the live server (STAGING_REMOTE_HOST is set)"
    elif getattr(settings, "STAGING_AUTO_IMPORT", False):
        role = "the staging server (STAGING_AUTO_IMPORT is on)"
    else:
        return []
    from progeo.helper.backup_import import backup_private_keys

    key_files = [getattr(settings, "BACKUP_REMOTE_GPG_KEY_FILE", ""),
                 *getattr(settings, "STAGING_IMPORT_GPG_KEY_FILES", ())]
    return [
        Warning(
            f"{path} is on {role}: the backup private key opens every bundle on the backup server.",
            hint="Move it to the admin machine (offline copy, README.md \"Backups\"). Staging only "
                 "needs staging-private-key.asc, the live server only the public keys.",
            id="progeo.W020",
        )
        for path in backup_private_keys([path for path in key_files if path])
    ]
