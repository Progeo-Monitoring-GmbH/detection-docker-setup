"""SessionAuthentication must come after the header-based authenticators.

The frontend is served from the same origin as the API, so the browser sends
the sessionid cookie (set by the token login) along with the JWT. If
SessionAuthentication matched first, DRF would enforce CSRF and reject every
POST/PATCH ("CSRF Failed: CSRF token missing.") - which logs the user out.

BasicAuthentication is not used at all: a password on every request would
skip the 2FA check (CaseInsensitiveEmailBackend) and end up in proxies and logs.
"""
import base64
import importlib
import inspect
import pkgutil

from django.conf import settings
from rest_framework.authentication import BasicAuthentication, SessionAuthentication
from rest_framework.test import APIClient

import progeo.v1.viewsets as viewsets_package
from progeo.tests import factories as f

PASSWORD = "Sehr-sicheres-Passwort-2026"


def _auth_class_lists():
    for module_info in pkgutil.iter_modules(viewsets_package.__path__):
        module = importlib.import_module(f"{viewsets_package.__name__}.{module_info.name}")
        for name, cls in inspect.getmembers(module, inspect.isclass):
            if cls.__module__ != module.__name__:
                continue
            if "authentication_classes" in vars(cls):
                yield f"{module.__name__}.{name}", list(cls.authentication_classes)
            for attr_name, attr in vars(cls).items():
                kwargs = getattr(attr, "kwargs", None)
                if isinstance(kwargs, dict) and "authentication_classes" in kwargs:
                    yield f"{module.__name__}.{name}.{attr_name}", list(kwargs["authentication_classes"])


def test_session_authentication_is_last_on_viewsets():
    offenders = [
        where for where, classes in _auth_class_lists()
        if SessionAuthentication in classes and classes[-1] is not SessionAuthentication
    ]
    assert not offenders, f"SessionAuthentication must be last: {offenders}"


def test_session_authentication_is_last_by_default():
    classes = settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"]
    assert classes[-1] == "rest_framework.authentication.SessionAuthentication"


def test_basic_authentication_is_not_a_default():
    classes = settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"]
    assert "rest_framework.authentication.BasicAuthentication" not in classes


def test_basic_authentication_is_on_no_viewset():
    offenders = [where for where, classes in _auth_class_lists() if BasicAuthentication in classes]
    assert not offenders, f"BasicAuthentication is not allowed: {offenders}"


def test_valid_basic_credentials_are_refused():
    user = f.make_user(email=f"{f.unique('basic')}@progeo.com", first_name="Jonas", last_name="Feldberg")
    user.set_password(PASSWORD)
    user.save(using=f.DB)
    raw = base64.b64encode(f"{user.email}:{PASSWORD}".encode()).decode()

    response = APIClient().get("/v1/location/", HTTP_AUTHORIZATION=f"Basic {raw}")

    assert response.status_code == 401
    # The same credentials are valid - on the login endpoint.
    login = APIClient().post("/api/token/", {"username": user.email, "password": PASSWORD}, format="json")
    assert login.status_code == 200
