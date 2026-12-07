"""Login by drawing a pattern (PATTERN_LOGIN_ENABLED, off by default).

The user connects points of a 3x3 grid in one stroke - as on a phone's lock
screen. No name is asked: the pattern alone finds the user and signs them in.
It is meant for installations where security is not the first concern (a
touch display on site), never as the login of a portal on the internet:

- about 380 000 patterns exist (6 to 9 points) - far fewer than passwords,
  and a pattern can be read off the display by anyone watching;
- a pattern exists only once (the login could not tell two users apart), so
  "already taken" tells whoever sets one that it is somebody's login.

What keeps that in bounds:

- at least MIN_POINTS points, every point once, a stroke never jumps over a
  point that is still free (the page takes such a point along);
- not for users with 2FA (the pattern would skip the second factor), not for
  the demo, and for staff/superusers only with PATTERN_LOGIN_ALLOW_STAFF;
- wrong patterns count per client in helper/login_throttle.py (3 free, then
  a doubling wait, locked after 10 in 15 minutes) and a correct pattern does
  not reset the count - a user's own pattern must not buy further guesses;
- setting a pattern needs the password and is limited to SET_LIMIT per hour
  and user, so nobody can try out which patterns are taken.

Stored is only a keyed hash of the point sequence (SECRET_KEY) - it has to be
the same for the same pattern (lookup, uniqueness), so no per-user salt. After
a new SECRET_KEY the stored patterns match nothing any more:
rotate_encryption_keys removes them and the users draw a new one.
"""
from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.crypto import salted_hmac

from progeo.helper import login_throttle
from progeo.helper.basics import elog, ilog, wlog

DB = "default"
GRID = 3
MIN_POINTS = 6
# A user may set a pattern this often per SET_WINDOW_SECONDS.
SET_LIMIT = 5
SET_WINDOW_SECONDS = 60 * 60
_HASH_SALT = "progeo.helper.pattern_login"


def enabled() -> bool:
    return bool(getattr(settings, "PATTERN_LOGIN_ENABLED", False))


def eligible(user) -> str | None:
    """None when `user` may log in with a pattern, else why not."""
    from progeo.helper import two_factor
    from progeo.helper.demo import is_demo_user

    if user is None or not user.is_active:
        return "inactive"
    # Staff and superusers are two things - either one is enough to refuse.
    privileged = bool(user.is_staff) or bool(user.is_superuser)
    if privileged and not getattr(settings, "PATTERN_LOGIN_ALLOW_STAFF", False):
        return "staff"
    if two_factor.is_enabled(user):
        return "two_factor"
    if is_demo_user(user):
        return "demo"
    return None


def available(user) -> bool:
    """Whether `user` may set and use a pattern here."""
    return enabled() and eligible(user) is None


def _between(first: int, second: int) -> int | None:
    """The point a straight stroke from `first` to `second` crosses, if any."""
    first_row, first_column = divmod(first, GRID)
    second_row, second_column = divmod(second, GRID)
    if (first_row + second_row) % 2 or (first_column + second_column) % 2:
        return None
    return (first_row + second_row) // 2 * GRID + (first_column + second_column) // 2


def normalize(points) -> tuple[int, ...] | None:
    """The pattern as a tuple of point numbers (0..8, row by row), None when
    it is none: too short, a point twice, or a jump over a free point."""
    if not isinstance(points, (list, tuple)) or not MIN_POINTS <= len(points) <= GRID * GRID:
        return None
    seen: list[int] = []
    for point in points:
        if isinstance(point, bool) or not isinstance(point, int) or not 0 <= point < GRID * GRID or point in seen:
            return None
        if seen:
            crossed = _between(seen[-1], point)
            if crossed is not None and crossed not in seen:
                return None
        seen.append(point)
    return tuple(seen)


def hash_pattern(points) -> str:
    return salted_hmac(_HASH_SALT, "-".join(str(point) for point in points), algorithm="sha256").hexdigest()


def has_pattern(user) -> bool:
    from progeo.v1.models import LoginPattern

    return LoginPattern.objects.using(DB).filter(user_id=getattr(user, "pk", user)).exists()


def _set_refused(user) -> str | None:
    """Counts this attempt to set a pattern: "too_many_changes" past
    SET_LIMIT, else None. Without the cache nothing is set ("try_later") -
    unlike a login, this can wait, and uncounted attempts would tell which
    patterns are taken."""
    from django.core.cache import cache

    key = f"progeo:pattern-set:{user.pk}"
    try:
        if cache.add(key, 1, SET_WINDOW_SECONDS):
            return None
        return None if cache.incr(key) <= SET_LIMIT else "too_many_changes"
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: see docstring
        elog(f"[pattern_login] attempts not counted (cache unavailable), pattern not set: {exc!r}")
        return "try_later"


def set_pattern(user, points) -> str | None:
    """Stores `points` as the pattern of `user` (replacing an older one).
    None when stored, else why not: "disabled", an eligible() reason,
    "invalid_pattern", "too_many_changes", "try_later" (the attempts cannot
    be counted right now) or "pattern_taken"."""
    from progeo.v1.models import LoginPattern

    if not enabled():
        return "disabled"
    reason = eligible(user)
    if reason:
        return reason
    pattern = normalize(points)
    if pattern is None:
        return "invalid_pattern"
    refused = _set_refused(user)
    if refused:
        return refused
    pattern_hash = hash_pattern(pattern)
    try:
        with transaction.atomic(using=DB):
            if LoginPattern.objects.using(DB).filter(pattern_hash=pattern_hash).exclude(user_id=user.pk).exists():
                raise IntegrityError("pattern taken")
            # *_id: the user lives in "default", the routers check instance relations.
            LoginPattern.objects.using(DB).update_or_create(
                user_id=user.pk,
                defaults={"pattern_hash": pattern_hash, "created": timezone.now(), "last_used_at": None},
            )
    except IntegrityError:
        # Also two users storing the same pattern at once (unique pattern_hash).
        wlog(f"[pattern_login] User {user.pk} chose a pattern that is taken")
        return "pattern_taken"
    ilog(f"[pattern_login] User {user.pk} set a login pattern")
    return None


def delete_pattern(user) -> bool:
    from progeo.v1.models import LoginPattern

    deleted, _ = LoginPattern.objects.using(DB).filter(user_id=getattr(user, "pk", user)).delete()
    return bool(deleted)


def _throttle_name(request) -> str:
    """The login throttle counts per login name - here there is none: the
    client stands in for it."""
    return f"pattern:{login_throttle.client_ip(request)}"


def login(points, request=None):
    """The user who drew `points`, None when nobody did (or may not use a
    pattern any more). Raises LoginThrottled after too many wrong patterns
    from this client - also for a correct one."""
    from progeo.v1.models import LoginPattern

    if not enabled():
        return None
    name = _throttle_name(request)
    wait = login_throttle.retry_after(name, request)
    if wait:
        raise login_throttle.LoginThrottled(wait)
    pattern = normalize(points)
    entry = None
    if pattern is not None:
        entry = (
            LoginPattern.objects.using(DB).select_related("user")
            .filter(pattern_hash=hash_pattern(pattern)).first()
        )
    if entry is None or eligible(entry.user) is not None:
        if entry is not None:
            wlog(f"[pattern_login] Pattern of user {entry.user_id} refused: {eligible(entry.user)}")
        login_throttle.record_failure(name, request)
        return None
    LoginPattern.objects.using(DB).filter(pk=entry.pk).update(last_used_at=timezone.now())
    ilog(f"[pattern_login] User {entry.user_id} logged in with a pattern")
    return entry.user
