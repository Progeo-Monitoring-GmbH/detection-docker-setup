"""DRF and simplejwt configuration, shared by progeo/settings.py and
progeo/tests/settings.py - one definition, so the test suite always
authenticates like production (test_deployment_settings.py checks it).

No Django imports: both settings modules load this before Django is set up."""
from datetime import timedelta


def rest_framework(datetime_format: str) -> dict:
    """settings.REST_FRAMEWORK."""
    return {
        "DATETIME_FORMAT": datetime_format,
        # RequestError (helper/basics.py) as its RequestFailed answer.
        "EXCEPTION_HANDLER": "progeo.helper.basics.request_exception_handler",

        "DEFAULT_PERMISSION_CLASSES": [
            "rest_framework.permissions.IsAuthenticated",
        ],
        "DEFAULT_AUTHENTICATION_CLASSES": [
            # DRF tokens (/auth/login/) expire after DRF_TOKEN_MAX_AGE_DAYS.
            "progeo.authentication.ExpiringTokenAuthentication",
            # Not rest_framework.authentication.BasicAuthentication: a password on
            # every request skips the 2FA check and ends up in proxies and logs.
            "rest_framework_simplejwt.authentication.JWTAuthentication",
            # Not progeo.authentication.TransferTokenAuthentication: device tokens
            # (?token= in URLs) only count on the ingest actions that list it.
            # Last: header-based auth (JWT/Token) must win. The SPA is same-origin, so
            # the browser also sends the sessionid cookie set at login; if the session
            # matched first, DRF would enforce CSRF and reject the POST (403).
            "rest_framework.authentication.SessionAuthentication",
        ],
        "DEFAULT_PARSER_CLASSES": [
            "rest_framework.parsers.JSONParser",
            "rest_framework.parsers.FormParser",
            "rest_framework.parsers.MultiPartParser",
        ],
    }


def simple_jwt(signing_key: str, verifying_key: str | None, refresh_token_days: int) -> dict:
    """settings.SIMPLE_JWT. Keys and the refresh lifetime differ per server."""
    return {
        "ACCESS_TOKEN_LIFETIME": timedelta(minutes=60),
        "REFRESH_TOKEN_LIFETIME": timedelta(days=refresh_token_days),
        "ROTATE_REFRESH_TOKENS": True,
        "BLACKLIST_AFTER_ROTATION": True,
        "UPDATE_LAST_LOGIN": True,

        "ALGORITHM": "HS256",
        "SIGNING_KEY": signing_key,
        "VERIFYING_KEY": verifying_key,
        "AUDIENCE": None,
        "ISSUER": None,
        "JWK_URL": None,
        "LEEWAY": 0,

        "AUTH_HEADER_TYPES": ("Bearer",),
        "AUTH_HEADER_NAME": "HTTP_AUTHORIZATION",
        "AUTH_COOKIE_SAMESITE": "samesite",
        "USER_ID_FIELD": "id",
        "USER_ID_CLAIM": "user_id",
        "USER_AUTHENTICATION_RULE": "rest_framework_simplejwt.authentication.default_user_authentication_rule",

        "AUTH_TOKEN_CLASSES": ("rest_framework_simplejwt.tokens.AccessToken",),
        "TOKEN_TYPE_CLAIM": "token_type",

        "JTI_CLAIM": "jti",
    }
