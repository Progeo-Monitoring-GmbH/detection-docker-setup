"""Serializers of the accounts and the login (JWT with the 2FA step)."""

from rest_framework import exceptions, serializers
from rest_framework_simplejwt.serializers import (
    TokenObtainPairSerializer,
    TokenObtainSerializer,
)

from progeo.helper.demo import is_demo_user
from progeo.v1.models import Account
from progeo.v1.serializers.base import ProgeoBaseSerializer


class AccountSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")

    class Meta:
        model = Account
        fields = "__all__"

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # The member list is staff business: an account can be shared by
        # many customers, who must not learn about each other.
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if not (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
            data.pop("users", None)
        return data

    @staticmethod
    def get_clazz_name(_):
        return "Account"


class TwoFactorRequired(exceptions.AuthenticationFailed):
    """The password was right, the 2FA code is missing ("otp_required") or
    wrong ("otp_invalid") - the login form asks for it."""

    def __init__(self, reason):
        super().__init__({"detail": "Two-factor code required", "reason": reason, "otp_required": True})


class ProgeoTokenObtainPairSerializer(TokenObtainPairSerializer):

    def update(self, instance, validated_data):
        pass

    def create(self, validated_data):
        pass

    def validate(self, attrs):
        # TokenObtainPairSerializer.validate with the 2FA step between the
        # password check and the tokens: no token exists before the code is right.
        from progeo.helper import login_throttle
        from progeo.helper.two_factor import check_login_code

        request = self.context.get("request")
        try:
            data = TokenObtainSerializer.validate(self, attrs)
        except exceptions.AuthenticationFailed:
            # Refused unchecked (too many failures): 429 with the seconds to wait.
            login_throttle.raise_if_throttled(request)
            raise
        otp = request.data.get("otp") if request is not None and hasattr(request.data, "get") else None
        error = check_login_code(self.user, otp, request)
        if error:
            login_throttle.raise_if_throttled(request)
            raise TwoFactorRequired(error)
        refresh = self.get_token(self.user)
        data["refresh"] = str(refresh)
        data["access"] = str(refresh.access_token)
        from django.contrib.auth.models import update_last_login
        from rest_framework_simplejwt.settings import api_settings

        if api_settings.UPDATE_LAST_LOGIN:
            update_last_login(None, self.user)
        return data

    @classmethod
    def get_token(cls, user):
        if user and user.is_active:
            return add_portal_claims(super().get_token(user), user)
        return {}


def add_portal_claims(token, user):
    """The portal's own claims on a JWT of `user` - the login's and the
    internal one of the MCP server (progeo/mcp/dispatch.py), so the
    middlewares (PendingAccess, TwoFactorRequired) see the same."""
    token["username"] = user.username
    token["is_staff"] = user.is_staff
    token["is_superuser"] = user.is_superuser
    # The read-only demo user - the frontend keeps it on the demo link
    # instead of the login page and shows the demo badge.
    token["is_demo"] = is_demo_user(user)
    # Access requested, not reviewed yet - the frontend shows only the
    # "being checked" panel, PendingAccessMiddleware refuses the rest.
    from progeo.helper.access_requests import is_pending_user

    token["is_pending"] = is_pending_user(user)
    # Staff that still have to set up 2FA (TWO_FACTOR_REQUIRED_FOR_STAFF)
    # see only that - TwoFactorRequiredMiddleware refuses the rest.
    from progeo.helper.two_factor import is_required

    token["two_factor_setup_required"] = is_required(user)

    return token
