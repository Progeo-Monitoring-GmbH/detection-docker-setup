"""Which database holds an account's rows - and the default account.

Account.db_name used to name that database, and AccountMiddleware bound
every request to account 1 (request.account). Both are gone: every account
lives in "default" - only the public demo has a database of its own
(settings.DEMO_DATABASE, project_dbs.demo_alias). The project rows of a
location are routed by its project_id on top of that (project_dbs.location_db).
Account.db_name stays in the table for now, but no code reads it to pick a
database (docs/archived/account_db_routing.md)."""
from django.db import DEFAULT_DB_ALIAS

from progeo.helper.demo import DEMO_ACCOUNT_HASHES

# The account that requests used to be bound to (AccountMiddleware): backups,
# the MfS log, transfer tokens and the template folder hang off it.
DEFAULT_ACCOUNT_ID = 1

_default_account = None


def is_demo_account(account) -> bool:
    """The demo account (and the former "Demo Partner" until demo_account
    merged it): its rows live in the demo database."""
    return getattr(account, "raw_hash", None) in DEMO_ACCOUNT_HASHES


def account_db(account) -> str:
    """Database alias of an account's rows (locations, tokens, backups, ...):
    the demo database for the demo account, "default" for every other one
    and for None. Whether that database is configured here is the caller's
    business (the demo database is only registered once it exists)."""
    if account is not None and is_demo_account(account):
        from progeo.helper.project_dbs import demo_alias

        return demo_alias()
    return DEFAULT_DB_ALIAS


def database_account(db):
    """The account a whole database is reported under (daily alarm report):
    the default account for "default", the demo account for the demo
    database, None for any other database."""
    from progeo.helper.project_dbs import demo_alias
    from progeo.v1.models import Account

    if db == DEFAULT_DB_ALIAS:
        return default_account()
    if db == demo_alias():
        return Account.objects.using(db).filter(raw_hash__in=DEMO_ACCOUNT_HASHES).order_by("pk").first()
    return None


def default_account():
    """Account DEFAULT_ACCOUNT_ID from "default", loaded on first use and kept
    for the process; None while it doesn't exist (not cached then)."""
    global _default_account
    if _default_account is None:
        from progeo.v1.models import Account

        _default_account = Account.objects.using(DEFAULT_DB_ALIAS).filter(pk=DEFAULT_ACCOUNT_ID).first()
    return _default_account


def forget_default_account():
    """Load the default account again on its next use (tests)."""
    global _default_account
    _default_account = None
