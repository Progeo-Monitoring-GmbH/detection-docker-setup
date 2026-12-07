"""Login by drawing a pattern (helper/pattern_login.py): only with
PATTERN_LOGIN_ENABLED, at least 6 points, a pattern exists once and belongs
to one user; staff, 2FA users and the demo have none; wrong patterns and
changes are throttled."""
import itertools

import pytest
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from progeo.helper import login_throttle, pattern_login, two_factor
from progeo.tests import factories as f
from progeo.v1.models import LoginPattern

PASSWORD = "Sehr-sicheres-Passwort-2026"
# 0 1 2
# 3 4 5
# 6 7 8
SNAKE = [0, 1, 2, 5, 4, 3]
OTHER = [6, 7, 8, 5, 4, 3]
WRONG = [2, 1, 0, 3, 4, 5]
LOGIN_URL = "/api/auth-support/pattern-login/"
SET_URL = "/v1/user/pattern/set/"


class Clock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(login_throttle, "_now", clock)
    return clock


_addresses = itertools.count(1)
# The client the test's pattern logins come from - wrong patterns count per
# client (in Redis, which outlives a test), so every test is its own.
_client = {"address": ""}


@pytest.fixture(autouse=True)
def own_client():
    number = next(_addresses)
    _client["address"] = f"203.0.113.{number % 250 + 1}"


@pytest.fixture(autouse=True)
def pattern_login_on(settings):
    settings.PATTERN_LOGIN_ENABLED = True
    settings.PATTERN_LOGIN_ALLOW_STAFF = False
    settings.LOGIN_BACKOFF_FREE_FAILURES = 3
    settings.LOGIN_BACKOFF_BASE_SECONDS = 2
    settings.LOGIN_BACKOFF_MAX_SECONDS = 300


def _user(**fields):
    user = f.make_user(**fields)
    user.set_password(PASSWORD)
    user.save(using=f.DB)
    return user


def _as(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _draw(pattern, address=None):
    return APIClient().post(LOGIN_URL, {"pattern": pattern}, format="json", REMOTE_ADDR=address or _client["address"])


def _code(secret, offset=0):
    return two_factor._totp(secret, two_factor._current_step() + offset)


# ============================================================================== the pattern itself


@pytest.mark.parametrize("points", [
    [0, 1, 2, 5, 4],                 # 5 points
    [0, 1, 2, 5, 4, 4],              # a point twice
    [0, 2, 1, 4, 3, 5],              # 0 -> 2 jumps over the free 1
    [0, 8, 4, 1, 2, 5],              # 0 -> 8 jumps over the free 4
    [0, 1, 2, 5, 4, 9],              # no such point
    [0, 1, 2, 5, 4, "3"],
    [0, 1, 2, 5, 4, True],
    [*range(9), 0],
    "012543",
    None,
])
def test_what_is_no_pattern(points):
    assert pattern_login.normalize(points) is None


@pytest.mark.parametrize("points", [
    SNAKE,
    [1, 0, 2, 5, 4, 3],              # 0 -> 2 over the 1 that is used already
    [4, 0, 8, 5, 2, 1],              # 0 -> 8 over the used 4
    [0, 5, 6, 1, 8, 3],              # knight moves cross no point
    [0, 1, 2, 5, 4, 3, 6, 7, 8],
])
def test_what_is_a_pattern(points):
    assert pattern_login.normalize(points) == tuple(points)


def test_the_number_of_patterns_is_what_the_docs_say():
    count = sum(
        1 for length in range(pattern_login.MIN_POINTS, 10)
        for points in itertools.permutations(range(9), length) if pattern_login.normalize(list(points))
    )
    assert count == 380_336


def test_only_a_keyed_hash_is_stored(settings):
    user = _user()
    assert pattern_login.set_pattern(user, SNAKE) is None

    stored = LoginPattern.objects.using(f.DB).get(user_id=user.pk).pattern_hash
    assert stored == pattern_login.hash_pattern(SNAKE) and len(stored) == 64
    settings.SECRET_KEY = "another-key-for-this-test"
    assert pattern_login.hash_pattern(SNAKE) != stored


# ============================================================================== logging in


def test_the_pattern_alone_logs_its_user_in():
    user = _user()
    other = _user()
    assert pattern_login.set_pattern(user, SNAKE) is None
    assert pattern_login.set_pattern(other, OTHER) is None

    response = _draw(SNAKE)

    assert response.status_code == 200, response.content
    assert str(AccessToken(response.data["access"])["user_id"]) == str(user.pk)
    assert response.data["refresh"] and response.data["forward"] == "/"
    user.refresh_from_db()
    assert user.last_login is not None
    assert LoginPattern.objects.using(f.DB).get(user_id=user.pk).last_used_at is not None
    assert str(AccessToken(_draw(OTHER).data["access"])["user_id"]) == str(other.pk)


def test_a_wrong_pattern_logs_nobody_in():
    assert pattern_login.set_pattern(_user(), SNAKE) is None

    for pattern in (WRONG, SNAKE[:5], None):
        response = _draw(pattern)
        assert response.status_code == 400
        assert response.data == {"reason": "invalid_pattern", "success": False}


def test_switched_off_there_is_no_pattern_login(settings):
    user = _user()
    assert pattern_login.set_pattern(user, SNAKE) is None
    settings.PATTERN_LOGIN_ENABLED = False

    assert _draw(SNAKE).status_code == 404
    assert APIClient().get("/api/auth-support/login-options/").data["pattern_login"] is False
    assert _as(user).get("/v1/user/pattern/").data["available"] is False
    response = _as(user).post(SET_URL, {"password": PASSWORD, "pattern": OTHER}, format="json")
    assert response.status_code == 400 and response.data["code"] == "pattern_unavailable"


def test_the_login_page_learns_that_it_is_on():
    assert APIClient().get("/api/auth-support/login-options/").data == {
        "pattern_login": True, "pattern_min_points": 6, "success": True,
    }


def test_a_pattern_stops_working_once_its_user_may_not_use_one():
    user = _user()
    assert pattern_login.set_pattern(user, SNAKE) is None

    user.is_active = False
    user.save(using=f.DB)
    assert _draw(SNAKE).status_code == 400
    user.is_active = True
    user.is_staff = True
    user.save(using=f.DB)
    assert _draw(SNAKE).status_code == 400
    user.is_staff = False
    user.save(using=f.DB)
    secret = two_factor.start_setup(user)["secret"]
    assert two_factor.confirm_setup(user, _code(secret, -1))
    assert _draw(SNAKE).status_code == 400


# ============================================================================== who may have one


def test_staff_and_superusers_have_none_unless_allowed(settings):
    staff = _user(staff=True)
    superuser = _user(is_superuser=True)

    assert pattern_login.eligible(staff) == "staff"
    assert pattern_login.eligible(superuser) == "staff"
    assert pattern_login.set_pattern(staff, SNAKE) == "staff"
    assert pattern_login.set_pattern(superuser, OTHER) == "staff"
    assert _as(staff).get("/v1/user/pattern/").data["available"] is False

    settings.PATTERN_LOGIN_ALLOW_STAFF = True
    assert pattern_login.set_pattern(staff, SNAKE) is None
    assert pattern_login.set_pattern(superuser, OTHER) is None
    assert str(AccessToken(_draw(SNAKE).data["access"])["user_id"]) == str(staff.pk)


def test_users_with_2fa_have_none():
    user = _user()
    secret = two_factor.start_setup(user)["secret"]
    assert two_factor.confirm_setup(user, _code(secret, -1))

    assert pattern_login.eligible(user) == "two_factor"
    response = _as(user).post(SET_URL, {"password": PASSWORD, "pattern": SNAKE}, format="json")
    assert response.status_code == 400 and response.data["code"] == "pattern_unavailable"
    assert not pattern_login.has_pattern(user)


# ============================================================================== setting one (Mein Konto)


def test_a_user_sets_changes_and_removes_the_pattern():
    user = _user()
    client = _as(user)
    assert client.get("/v1/user/pattern/").data == {"available": True, "set": False, "min_points": 6, "success": True}

    response = client.post(SET_URL, {"password": PASSWORD, "pattern": SNAKE}, format="json")
    assert response.status_code == 200 and response.data["set"] is True
    assert client.get("/v1/user/profile/").data["pattern_login"] == {"available": True, "set": True, "min_points": 6}

    assert client.post(SET_URL, {"password": PASSWORD, "pattern": OTHER}, format="json").status_code == 200
    assert LoginPattern.objects.using(f.DB).filter(user_id=user.pk).count() == 1
    assert _draw(SNAKE).status_code == 400
    assert _draw(OTHER).status_code == 200

    assert client.post("/v1/user/pattern/delete/", {}, format="json").data["set"] is False
    assert _draw(OTHER).status_code == 400


def test_setting_needs_the_password():
    user = _user()

    response = _as(user).post(SET_URL, {"password": "falsch", "pattern": SNAKE}, format="json")

    assert response.status_code == 400 and response.data["code"] == "wrong_password"
    assert not pattern_login.has_pattern(user)


def test_a_short_pattern_is_not_stored():
    user = _user()

    response = _as(user).post(SET_URL, {"password": PASSWORD, "pattern": SNAKE[:5]}, format="json")

    assert response.status_code == 400 and response.data["code"] == "invalid_pattern"
    assert not pattern_login.has_pattern(user)


def test_a_pattern_exists_only_once():
    first = _user()
    second = _user()
    assert pattern_login.set_pattern(first, SNAKE) is None

    response = _as(second).post(SET_URL, {"password": PASSWORD, "pattern": SNAKE}, format="json")

    assert response.status_code == 400 and response.data["code"] == "pattern_taken"
    assert not pattern_login.has_pattern(second)
    # The own pattern again is no conflict.
    assert pattern_login.set_pattern(first, SNAKE) is None
    assert str(AccessToken(_draw(SNAKE).data["access"])["user_id"]) == str(first.pk)


def test_nobody_can_try_out_which_patterns_are_taken():
    user = _user()
    patterns = [list(points) for points in itertools.islice(
        (points for points in itertools.permutations(range(9), 6) if pattern_login.normalize(list(points))),
        pattern_login.SET_LIMIT + 1,
    )]

    answers = [pattern_login.set_pattern(user, pattern) for pattern in patterns]

    assert answers == [None] * pattern_login.SET_LIMIT + ["too_many_changes"]
    assert LoginPattern.objects.using(f.DB).get(user_id=user.pk).pattern_hash == pattern_login.hash_pattern(
        patterns[pattern_login.SET_LIMIT - 1])


def test_without_the_cache_no_pattern_is_set_and_the_answer_says_so(monkeypatch):
    """Not "changed too often": on a system whose Redis URL was broken that
    answer sent the user looking for a limit nobody had reached."""
    from django.core.cache import cache

    def unavailable(*args, **kwargs):
        raise ValueError("Port could not be cast to integer value as 'x'")

    monkeypatch.setattr(cache, "add", unavailable)
    user = _user()

    response = _as(user).post(SET_URL, {"password": PASSWORD, "pattern": SNAKE}, format="json")

    assert response.status_code == 400 and response.data["code"] == "try_later"
    assert not pattern_login.has_pattern(user)


def test_a_deleted_user_frees_the_pattern():
    first = _user()
    assert pattern_login.set_pattern(first, SNAKE) is None

    first.delete()

    assert pattern_login.set_pattern(_user(), SNAKE) is None


# ============================================================================== guessing


def test_wrong_patterns_make_the_client_wait(clock):
    user = _user()
    assert pattern_login.set_pattern(user, SNAKE) is None

    for _ in range(3):
        assert _draw(WRONG).status_code == 400
    refused = _draw(SNAKE)

    assert refused.status_code == 429, refused.content
    assert refused["Retry-After"] == "2"
    assert refused.json() == {"detail": "Too many failed attempts", "code": "login_throttled", "retry_after": 2}
    clock.now += 2
    assert _draw(SNAKE).status_code == 200


def test_a_correct_pattern_does_not_buy_further_guesses(clock):
    assert pattern_login.set_pattern(_user(), SNAKE) is None

    for _ in range(3):
        assert _draw(WRONG).status_code == 400
    clock.now += 2
    assert _draw(SNAKE).status_code == 200
    assert _draw(WRONG).status_code == 400

    # The 4th failure: 4 s - the login in between did not reset the count.
    assert _draw(WRONG)["Retry-After"] == "4"


def test_another_client_is_not_slowed_down(clock):
    assert pattern_login.set_pattern(_user(), SNAKE) is None

    for _ in range(3):
        assert _draw(WRONG, "198.51.100.7").status_code == 400

    assert _draw(SNAKE, "198.51.100.7").status_code == 429
    assert _draw(SNAKE, "198.51.100.8").status_code == 200


# ============================================================================== new SECRET_KEY


def test_a_new_secret_key_removes_the_patterns(monkeypatch, settings):
    from io import StringIO

    from django.core.management import call_command

    user = _user()
    assert pattern_login.set_pattern(user, SNAKE) is None
    out = StringIO()

    monkeypatch.setenv("ROTATE_OLD_SECRET_KEY", settings.SECRET_KEY)
    call_command("rotate_encryption_keys", "--apply", stdout=out)
    assert pattern_login.has_pattern(user) and "Login patterns - 1 kept" in out.getvalue()

    monkeypatch.setenv("ROTATE_OLD_SECRET_KEY", "the-key-before-the-rotation")
    call_command("rotate_encryption_keys", stdout=out)
    assert pattern_login.has_pattern(user)
    call_command("rotate_encryption_keys", "--apply", stdout=out)
    assert not pattern_login.has_pattern(user) and "Login patterns - 1 removed" in out.getvalue()
