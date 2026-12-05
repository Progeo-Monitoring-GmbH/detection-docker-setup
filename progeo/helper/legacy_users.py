"""The users of the old platform for the migration: from the exports of
data-progeo.net/DB/admin/bad_*.php (media/setup/migration) to the
migration.json that `manage.py import_users migration.json` runs.

    bad_user.php.json      one row per login: name, vname, email, mobil, Lang,
                           rights (u = customer, s = customer with several
                           projects, a = ProGeo admin), confirm (yes/no)
    bad_reluser.php.json   user <-> project: email, project_id, status
                           (Usr / SUsr / Mail / DFH; Admin / Master = ProGeo),
                           conf, and the notification flags EAlarm, ETO, EPost
                           (mail: alarm, timeout, news) and SAlarm, STO (SMS)
    bad_projects.php.json  the project numbers that exist
    logins (optional)      when each user last logged in - only users seen
                           since the cut-off are migrated

`date` and `user_ip` of bad_reluser are when and from where the relation was
written (one address appears for dozens of customers: the ProGeo admin who
added them), never a login - they are no substitute for the login log.

Pure functions, no database: the builder decides who moves and with which
projects; import_users (helper/user_provisioning.py) creates the users and
their ProgeoAccess rows and resolves the project numbers to locations.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import UTC, datetime

from django.core.exceptions import ValidationError
from django.core.validators import validate_email

FORMAT_VERSION = 1

# Relation states that are access of a customer. Admin / Master are ProGeo
# staff on (nearly) every project - staff accounts are set up by hand.
CUSTOMER_STATES = ("Usr", "SUsr", "Mail", "DFH")
STAFF_STATES = ("Admin", "Master")

# ProGeo's own addresses: staff, created by hand, never by the import.
STAFF_DOMAINS = ("progeo.com",)

# Legacy Lang -> portal language (de / en / nl; French users get English).
LANGUAGES = {"DE": "de", "EN": "en", "NL": "nl", "FR": "en"}

# ProgeoAccess bits (progeo/v1/models/access.py) - repeated here so the
# builder stays free of Django models.
EMAIL, SMS = 1, 2
ALARM, TIMEOUT, NEWS = 1, 2, 4

# A plain "id" is never a user id here: in bad_usrlog it numbers the log row.
_LOGIN_ID_KEYS = ("user_id", "uid", "usr_id", "userid")
_LOGIN_MAIL_KEYS = ("email", "mail", "user", "login")
_LOGIN_TIME_KEYS = ("last_login", "lastlogin", "login_time", "logintime", "logtime", "date", "datum", "zeit", "time",
                    "ts", "timestamp")
# bad_usrlog logs every action (activity: "login", "logout", "unzul.
# Anmeldevers." = failed attempt, "neues System", "Account angelegt", ...);
# only a successful login counts. Rows without an activity column are logins.
_LOGIN_ACTIVITY_KEYS = ("activity", "action", "aktion", "event")
LOGIN_ACTIVITIES = frozenset({"login"})
_TIME_FORMATS = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%d.%m.%Y %H:%M:%S", "%d.%m.%Y %H:%M",
                 "%d.%m.%Y")


def clean_email(raw) -> str | None:
    """The address in lower case, or None if it is none (empty, "ChipID 123",
    deactivated with a leading "_")."""
    email = str(raw or "").strip().lower()
    if not email or email.startswith("_"):
        return None
    try:
        validate_email(email)
    except ValidationError:
        return None
    return email


def clean_mobile(raw) -> str | None:
    """"+49-151 1234/567" -> "+491511234567", "0049..." -> "+49..."."""
    value = "".join(ch for ch in str(raw or "") if ch.isdigit() or ch == "+")
    if value.startswith("00"):
        value = "+" + value[2:]
    return value if len(value.lstrip("+")) >= 6 else None


def _flag(row, key) -> bool:
    return str(row.get(key) or "0").strip() == "1"


def notification_bits(row, has_mobile: bool) -> tuple[int, int, bool]:
    """(transport, type, widened) for one bad_reluser row.

    The new rule has one channel mask and one event mask, the old one a flag
    per channel and event. So SMS for alarms plus mail for timeouts becomes
    mail+SMS for both - `widened` marks such rows (more messages, none lost).
    SMS flags of a user without a mobile number are dropped."""
    email_events = (ALARM if _flag(row, "EAlarm") else 0) | (TIMEOUT if _flag(row, "ETO") else 0) \
        | (NEWS if _flag(row, "EPost") else 0)
    sms_events = (ALARM if _flag(row, "SAlarm") else 0) | (TIMEOUT if _flag(row, "STO") else 0)
    if not has_mobile:
        sms_events = 0
    transport = (EMAIL if email_events else 0) | (SMS if sms_events else 0)
    events = email_events | sms_events
    widened = bool(email_events and sms_events and email_events != sms_events)
    return transport, events, widened


def _parse_time(value) -> datetime | None:
    text = str(value or "").strip()
    if not text or text.startswith("0000"):
        return None
    if text.isdigit():
        number = int(text)
        if number > 10**11:  # milliseconds
            number //= 1000
        return datetime.fromtimestamp(number, tz=UTC) if number else None
    for fmt in _TIME_FORMATS:
        try:
            return datetime.strptime(text, fmt).replace(tzinfo=UTC)
        except ValueError:
            continue
    return None


def read_logins(rows, users) -> dict[str, datetime]:
    """{email: last login} from a login export. Takes whatever the rows name
    the user by - a user id of bad_user or the address - and the time as
    epoch seconds or a date string; the latest login per user wins. Rows
    with an activity other than a successful login are left out.
    Raises ValueError when no row has both."""
    by_id = {str(user.get("id")): clean_email(user.get("email")) for user in users}
    last: dict[str, datetime] = {}
    for row in rows:
        keys = {str(key).lower(): key for key in row}
        activity_key = next((keys[k] for k in _LOGIN_ACTIVITY_KEYS if k in keys), None)
        if activity_key is not None and str(row[activity_key] or "").strip().lower() not in LOGIN_ACTIVITIES:
            continue
        moment = next((t for k in _LOGIN_TIME_KEYS if k in keys and (t := _parse_time(row[keys[k]]))), None)
        if moment is None:
            continue
        email = next((e for k in _LOGIN_MAIL_KEYS if k in keys and (e := clean_email(row[keys[k]]))), None)
        if email is None:
            email = next((by_id.get(str(row[keys[k]]).strip()) for k in _LOGIN_ID_KEYS
                          if k in keys and by_id.get(str(row[keys[k]]).strip())), None)
        if email and (email not in last or moment > last[email]):
            last[email] = moment
    if not last:
        raise ValueError("The login export names no user with a login time "
                         "(user: email or user_id; time: logtime, last_login, date, ...; activity: login)")
    return last


def months_before(moment: datetime, months: int) -> datetime:
    """The same day `months` calendar months earlier (the 31st -> the month's last day)."""
    month_index = moment.year * 12 + moment.month - 1 - months
    year, month = divmod(month_index, 12)
    month += 1
    day = moment.day
    while day > 28:
        try:
            return moment.replace(year=year, month=month, day=day)
        except ValueError:
            day -= 1
    return moment.replace(year=year, month=month, day=day)


def build(users, relations, projects, logins: dict[str, datetime] | None = None, since: datetime | None = None,
          confirmed_only: bool = False, now: datetime | None = None) -> dict:
    """The migration document: {"version", "generated", "filter", "stats",
    "users": [...], "skipped": [...]}.

    Logins ("kind": "user", "invite": true): a bad_user row with
    confirm=yes, a valid address that is not ProGeo's, rights other than
    "a", a login since `since` (when `logins` is given) and at least one
    customer relation to an existing project.

    Contacts ("kind": "contact", "invite": false): addresses with customer
    relations but no bad_user row - mail recipients (Mail / DFH) and users
    deleted from the user table. They become users without the info mail,
    so their notifications go on; the login filter does not apply to them
    (they never had a login)."""
    now = now or datetime.now(tz=UTC)
    project_ids = {str(row.get("project_ID")).strip() for row in projects}

    relations_by_email = defaultdict(list)
    for row in relations:
        email = clean_email(row.get("email"))
        if email:
            relations_by_email[email].append(row)

    users_by_email = defaultdict(list)
    for user in users:
        email = clean_email(user.get("email"))
        if email:
            users_by_email[email].append(user)

    stats = Counter()
    result_users, skipped = [], []

    def skip(legacy_id, email, reason, **extra):
        stats[f"skipped_{reason}"] += 1
        skipped.append({"legacy_id": legacy_id, "email": email, "reason": reason, **extra})

    def access_of(email, mobile):
        access, seen = [], set()
        for row in sorted(relations_by_email.get(email, []), key=lambda r: _int(r.get("project_id")) or 0):
            status = str(row.get("status") or "").strip()
            project = str(row.get("project_id") or "").strip()
            confirmed = str(row.get("conf") or "").strip().lower() == "y"
            if status not in CUSTOMER_STATES:
                stats["relations_staff_state"] += 1
                continue
            if project not in project_ids or not project.isdigit():
                stats["relations_unknown_project"] += 1
                continue
            if confirmed_only and not confirmed:
                stats["relations_unconfirmed"] += 1
                continue
            if project in seen:
                continue
            seen.add(project)
            transport, events, widened = notification_bits(row, bool(mobile))
            stats["relations_widened"] += widened
            stats["relations_sms_dropped"] += bool(not mobile and (_flag(row, "SAlarm") or _flag(row, "STO")))
            stats[f"relations_{status}"] += 1
            access.append({"project_id": int(project), "transport": transport, "type": events,
                           "legacy_status": status, "confirmed": confirmed})
        return access

    for user in sorted(users, key=lambda row: _int(row.get("id")) or 0):
        legacy_id = _int(user.get("id"))
        email = clean_email(user.get("email"))
        if email is None:
            skip(legacy_id, str(user.get("email") or "").strip(), "invalid_email")
            continue
        if len(users_by_email[email]) > 1:
            skip(legacy_id, email, "duplicate_email")
            continue
        if _is_staff_address(email):
            skip(legacy_id, email, "progeo_address", rights=user.get("rights"))
            continue
        if user.get("rights") == "a":
            skip(legacy_id, email, "legacy_admin")
            continue
        if str(user.get("confirm") or "").strip().lower() != "yes":
            skip(legacy_id, email, "unconfirmed")
            continue
        last_login = logins.get(email) if logins is not None else None
        if logins is not None and (last_login is None or (since is not None and last_login < since)):
            skip(legacy_id, email, "no_recent_login", last_login=last_login.isoformat() if last_login else None)
            continue
        mobile = clean_mobile(user.get("mobil"))
        access = access_of(email, mobile)
        if not access:
            skip(legacy_id, email, "no_projects")
            continue
        result_users.append({
            "kind": "user",
            "invite": True,
            "legacy_id": legacy_id,
            "email": email,
            "first_name": str(user.get("vname") or "").strip(),
            "last_name": str(user.get("name") or "").strip(),
            "company": str(user.get("cmp") or "").strip(),
            "language": LANGUAGES.get(str(user.get("Lang") or "").strip().upper()),
            "mobile": mobile,
            "legacy_rights": user.get("rights"),
            "legacy_owner": str(user.get("owner") or "").strip(),
            "last_login": last_login.isoformat() if last_login else None,
            "access": access,
        })

    for email in sorted(set(relations_by_email) - set(users_by_email)):
        if _is_staff_address(email):
            skip(None, email, "contact_progeo_address")
            continue
        access = access_of(email, None)
        if not access:
            skip(None, email, "contact_no_projects")
            continue
        result_users.append({
            "kind": "contact",
            "invite": False,
            "legacy_id": None,
            "email": email,
            "first_name": "",
            "last_name": "",
            "company": "",
            "language": None,
            "mobile": None,
            "legacy_rights": None,
            "legacy_owner": "",
            "last_login": None,
            "access": access,
        })

    kinds = Counter(user["kind"] for user in result_users)
    stats["users"] = kinds["user"]
    stats["contacts"] = kinds["contact"]
    stats["access_rows"] = sum(len(user["access"]) for user in result_users)
    stats["projects"] = len({entry["project_id"] for user in result_users for entry in user["access"]})

    return {
        "version": FORMAT_VERSION,
        "generated": now.isoformat(timespec="seconds"),
        "filter": {"logins_since": since.isoformat() if since else None, "login_filter": logins is not None,
                   "confirmed_only": confirmed_only},
        "stats": dict(sorted(stats.items())),
        "users": result_users,
        "skipped": skipped,
    }


def _is_staff_address(email: str) -> bool:
    return email.rsplit("@", 1)[-1] in STAFF_DOMAINS


def _int(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None
