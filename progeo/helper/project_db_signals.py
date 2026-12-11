"""Keeps the mirrored rows of the project databases in step with "default"
(see project_dbs.py). Only active while PROJECT_DB_SPLIT is on - before the
cut-over `split_project_dbs` refreshes the mirrors on every run.

Saves are copied after the "default" transaction commits. Deletes run
through the ORM in the project database, so they cascade over the project
rows there exactly like they did in "default" (location -> devices ->
measurements -> alarms).
"""

import threading

from django.apps import apps
from django.conf import settings
from django.contrib.auth.models import User
from django.core.signals import request_started
from django.db import DEFAULT_DB_ALIAS, connections, router, transaction
from django.db.models.deletion import Collector
from django.db.models.signals import m2m_changed, post_delete, post_save, pre_save
from django.dispatch import receiver
from psycopg2 import sql

from progeo.helper.basics import elog, wlog
from progeo.helper.project_db_copy import transfer_rows
from progeo.helper.project_dbs import (
    bootstrap_project_dbs,
    existing_project_aliases,
    map_databases,
    mirrored_models,
    project_alias,
    project_key,
    register_project_db,
    split_enabled,
)
from progeo.v1.models import Account, ProgeoDevice, ProgeoLocation, UserProfile

# Web processes (daphne, runserver) register the project databases on their
# first request; celery does it in progeo/celery.py.
request_started.connect(bootstrap_project_dbs, dispatch_uid="progeo.bootstrap_project_dbs")


def _active(using, raw=False):
    return split_enabled() and using == DEFAULT_DB_ALIAS and not raw


def _existing(aliases):
    """The `aliases` whose database exists - registered, because only web
    and celery processes register them up front (bootstrap_project_dbs):
    in a management command or shell the alias would be unknown."""
    existing = set(existing_project_aliases())
    return sorted(register_project_db(alias) for alias in set(aliases) if alias in existing)


_local = threading.local()


class _MirrorBatch:
    """The mirrored rows one "default" transaction touched, copied after its
    commit in one pass: one connection per project database for all of them,
    spread over map_databases' threads. Row by row, a command saving a few
    dozen users/memberships (demo_account) opened ~1000 connections per row
    - tens of thousands in a row."""

    def __init__(self):
        self.rows = {}  # model -> {pk: set of aliases, or None = every project database}
        self.deletes = {}  # the same for rows deleted in "default"
        self.accounts = set()  # accounts whose Account.users rows are replaced

    def payload(self):
        """JSON for mirror_project_rows_task (celery)."""
        def encode(target):
            return {model._meta.label: [[pk, None if aliases is None else sorted(aliases)]
                                        for pk, aliases in rows.items()]
                    for model, rows in target.items()}

        return {"rows": encode(self.rows), "deletes": encode(self.deletes), "accounts": sorted(self.accounts)}

    @classmethod
    def from_payload(cls, payload):
        batch = cls()
        for key, add in (("rows", batch.add), ("deletes", batch.add_delete)):
            for label, rows in payload.get(key, {}).items():
                model = apps.get_model(label)
                for pk, aliases in rows:
                    add(model, pk, aliases)
        batch.accounts = set(payload.get("accounts", ()))
        return batch

    def dispatch(self):
        """After the commit: flush in celery (PROJECT_DB_MIRROR_ASYNC) - copying
        (or deleting) a user in ~1000 project databases kept staff_user_update
        waiting ~1 min.
        Inline inside celery tasks, with the switch off or when the broker is down."""
        from progeo.helper.outbound import _inside_celery_task

        if getattr(settings, "PROJECT_DB_MIRROR_ASYNC", False) and not _inside_celery_task():
            from progeo.tasks import mirror_project_rows_task

            try:
                mirror_project_rows_task.apply_async([self.payload()], retry=False)
                return
            except Exception as exc:  # noqa: BLE001 - the mirror must not get lost
                wlog(f"Could not queue the mirror ({exc!r}) - copying inline", tag="[PROJECT_DB]")
        self.flush()

    def add(self, model, pk, aliases=None):
        self._add(self.rows, model, pk, aliases)

    def add_delete(self, model, pk, aliases=None):
        self._add(self.deletes, model, pk, aliases)

    @staticmethod
    def _add(target, model, pk, aliases):
        rows = target.setdefault(model, {})
        if aliases is None or (pk in rows and rows[pk] is None):
            rows[pk] = None
        else:
            rows[pk] = rows.get(pk, set()) | set(aliases)

    def _targets(self):
        """{alias: {"rows"|"deletes": {model: [pks]}}} - aliases registered (see _existing)."""
        every = _existing(existing_project_aliases())
        targets = {alias: {"rows": {}, "deletes": {}} for alias in every} if self.accounts else {}
        for key, source in (("rows", self.rows), ("deletes", self.deletes)):
            for model, rows in source.items():
                for pk, aliases in rows.items():
                    for alias in every if aliases is None else _existing(aliases):
                        target = targets.setdefault(alias, {"rows": {}, "deletes": {}})
                        target[key].setdefault(model, []).append(pk)
        return targets

    def flush(self):
        through = Account.users.through
        # Profiles are unique per user: rows of the same user under another
        # pk would clash. Read from "default" after the commit, so profiles
        # that are gone (deleted, rolled back) neither delete nor copy anything.
        profiles = dict(
            UserProfile.objects.using(DEFAULT_DB_ALIAS)
            .filter(pk__in=list(self.rows.get(UserProfile, ())))
            .values_list("pk", "user_id")
        )
        # Each profile's user along (parents first): a profile saved outside the
        # transaction that created its user (an invitation's start_in_language)
        # is a batch of its own, and its celery task ran before the user's -
        # "Key (user_id)=(52) is not present in table auth_user" in ~400 databases.
        for pk, aliases in list(self.rows.get(UserProfile, {}).items()):
            if pk in profiles:
                self.add(User, profiles[pk], aliases)
        targets = self._targets()

        def mirror(alias):
            rows, deletes = targets[alias]["rows"], targets[alias]["deletes"]
            try:
                with transaction.atomic(using=alias):
                    _lock_mirror(alias)
                    for model in reversed(mirrored_models()):  # children first
                        pks = sorted(deletes.get(model, ()))
                        if pks:
                            _delete_in_project_db(model, pks, alias)
                    for model in mirrored_models():  # parents first
                        if model is through:
                            if self.accounts:
                                accounts = sorted(self.accounts)
                                through.objects.using(alias).filter(account_id__in=accounts).delete()
                                transfer_rows(through, sql.SQL("account_id = ANY(%s)"), [accounts], alias, upsert=True)
                            continue
                        pks = sorted(rows.get(model, ()))
                        if not pks:
                            continue
                        if model is UserProfile:
                            _drop_clashing_profiles(alias, {pk: profiles[pk] for pk in pks if pk in profiles})
                        where = sql.SQL("{} = ANY(%s)").format(sql.Identifier(model._meta.pk.column))
                        transfer_rows(model, where, [pks], alias, upsert=True)
            except Exception as exc:  # noqa: BLE001 - the next sync_default / split run repairs the mirror
                touched = ", ".join([*(f"{model.__name__}{sorted(pks)}" for model, pks in rows.items()),
                                     *(f"delete {model.__name__}{sorted(pks)}" for model, pks in deletes.items())])
                if self.accounts:
                    touched = ", ".join(filter(None, [touched, f"Account.users{sorted(self.accounts)}"]))
                elog(f"mirror {touched} -> {alias} failed: {exc!r}", tag="[PROJECT_DB]")

        map_databases(mirror, sorted(targets))


class _ProjectDbCollector(Collector):
    """Django's delete collector, limited to the tables `using` has - every
    one the router migrates there. The plain one also follows User to the
    "default"-only tables (oauth2) - in a project database that failed
    ("relation oauth2_provider_application does not exist") and the user was
    never deleted there. A fixed list of project + mirrored models instead
    missed the account's own tables of the demo database (AlarmDailyReport):
    "violates foreign key constraint ... progeo_alarmdailyreport"."""

    def related_objects(self, related_model, related_fields, objs):
        if not router.allow_migrate_model(self.using, related_model):
            return related_model._base_manager.using(self.using).none()
        return super().related_objects(related_model, related_fields, objs)


def _delete_in_project_db(model, pks, alias):
    """Delete the rows like the ORM in "default": cascades over the project rows
    (location -> devices -> measurements -> alarms, user -> access rules)."""
    objs = list(model._base_manager.using(alias).filter(pk__in=pks))
    if objs:
        collector = _ProjectDbCollector(alias)
        collector.collect(objs)
        collector.delete()


# pg advisory lock key of the mirror writes ("PMIR").
MIRROR_LOCK_KEY = 0x504D4952


def _lock_mirror(alias):
    """Wait for the other mirror writes into `alias`; held until this
    transaction ends. The batches of one invitation (the user, its profile)
    are separate celery tasks running at the same time: ON CONFLICT (id)
    does not cover the profile's user_id unique index, so two concurrent
    copies of the same profile failed with UniqueViolation.
    Raw SQL: the ORM has no advisory locks; constant key, no input."""
    with connections[alias].cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [MIRROR_LOCK_KEY])


def _drop_clashing_profiles(alias, profiles):
    """Delete the profiles of `profiles`' users ({pk: user_id}) that have another pk in `alias`."""
    if not profiles:
        return
    with connections[alias].cursor() as cursor:
        cursor.cursor.execute(
            sql.SQL("DELETE FROM {} WHERE user_id = ANY(%s) AND NOT {} = ANY(%s)").format(
                sql.Identifier(UserProfile._meta.db_table), sql.Identifier(UserProfile._meta.pk.column)
            ),
            [sorted(set(profiles.values())), sorted(profiles)],
        )


def ensure_users_in(alias, user_ids):
    """Copy the `user_ids` (with their profiles) into the project database
    `alias` now, if they are not there yet - before a row there points at
    them (ProgeoAccess.user). The regular mirror runs after the commit, in
    celery: a user created moments ago (an invitation) is missing in the
    project database until then, and the access row broke its foreign key.
    Reads "default" on the caller's connection, so a user of the still open
    transaction is copied as well."""
    user_ids = sorted({int(user_id) for user_id in user_ids if user_id})
    # Project databases only - an account's own legacy database has its own users.
    if not user_ids or alias == DEFAULT_DB_ALIAS or not split_enabled() or alias not in existing_project_aliases():
        return
    present = set(User.objects.using(alias).filter(pk__in=user_ids).values_list("pk", flat=True))
    missing = [user_id for user_id in user_ids if user_id not in present]
    if not missing:
        return
    profiles = dict(
        UserProfile.objects.using(DEFAULT_DB_ALIAS).filter(user_id__in=missing).values_list("pk", "user_id")
    )
    with transaction.atomic(using=alias):
        _lock_mirror(alias)
        transfer_rows(User, sql.SQL("{} = ANY(%s)").format(sql.Identifier(User._meta.pk.column)),
                      [missing], alias, upsert=True)
        if profiles:
            _drop_clashing_profiles(alias, profiles)
            transfer_rows(UserProfile, sql.SQL("{} = ANY(%s)").format(sql.Identifier(UserProfile._meta.pk.column)),
                          [sorted(profiles)], alias, upsert=True)


def _queue(add):
    """add(batch) for the batch of the open "default" transaction. A new
    batch when the last one's flush already ran or went with a rollback;
    its flush is scheduled after the rows are in, because outside a
    transaction on_commit runs it at once (every save its own batch)."""
    batch = getattr(_local, "batch", None)
    pending = connections[DEFAULT_DB_ALIAS].run_on_commit
    fresh = batch is None or not any(batch.dispatch in callback for callback in pending)
    if fresh:
        batch = _local.batch = _MirrorBatch()
    add(batch)
    if fresh:
        transaction.on_commit(batch.dispatch, using=DEFAULT_DB_ALIAS)


def _mirror_row(model, pk, aliases=None):
    """Upsert one row into `aliases` (None: every project database) after commit."""
    _queue(lambda batch: batch.add(model, pk, aliases))


def _delete_row(model, pk, aliases=None):
    """Delete one row in `aliases` (None: every project database) after commit."""
    _queue(lambda batch: batch.add_delete(model, pk, aliases))


# ---------------------------------------------------------------------------- users / accounts

@receiver(post_save, sender=User)
def _mirror_user(sender, instance, raw, using, update_fields=None, **kwargs):
    # Every login saves last_login - not worth a write into every project database.
    if not _active(using, raw) or (update_fields and set(update_fields) <= {"last_login"}):
        return
    _mirror_row(User, instance.pk)


@receiver(post_save, sender=UserProfile)
def _mirror_user_profile(sender, instance, raw, using, **kwargs):
    if _active(using, raw):
        _mirror_row(UserProfile, instance.pk)


@receiver(post_save, sender=Account)
def _mirror_account(sender, instance, raw, using, **kwargs):
    if _active(using, raw):
        _mirror_row(Account, instance.pk)


@receiver(m2m_changed, sender=Account.users.through)
def _mirror_account_users(sender, instance, action, using, pk_set=None, **kwargs):
    if not _active(using) or action not in ("post_add", "post_remove", "post_clear"):
        return
    # Replace the mirrored rows of the touched accounts: account.users.* ->
    # that account, user.accounts.* -> the accounts in pk_set (clear: all).
    if isinstance(instance, Account):
        accounts = [instance.pk]
    elif pk_set:
        accounts = list(pk_set)
    else:
        accounts = list(Account.objects.using(using).values_list("pk", flat=True))
    _queue(lambda batch: batch.accounts.update(accounts))


@receiver(post_delete, sender=User)
def _delete_user(sender, instance, using, **kwargs):
    if _active(using):
        _delete_row(User, instance.pk)


@receiver(post_delete, sender=UserProfile)
def _delete_user_profile(sender, instance, using, **kwargs):
    if _active(using):
        _delete_row(UserProfile, instance.pk)


@receiver(post_delete, sender=Account)
def _delete_account(sender, instance, using, **kwargs):
    if _active(using):
        _delete_row(Account, instance.pk)


# ---------------------------------------------------------------------------- locations

def _location_aliases(location_id):
    """Project databases that mirror a location: its own project and the
    projects of all its child locations (parents are mirrored downwards)."""
    table = sql.Identifier(ProgeoLocation._meta.db_table)
    query = sql.SQL(
        "WITH RECURSIVE tree AS ("
        " SELECT id, project_id FROM {table} WHERE id = %s"
        " UNION"
        " SELECT c.id, c.project_id FROM {table} c JOIN tree ON c.parent_location_id = tree.id"
        ") SELECT DISTINCT project_id FROM tree"
    ).format(table=table)
    with connections[DEFAULT_DB_ALIAS].cursor() as cursor:
        cursor.cursor.execute(query, [location_id])
        return [project_alias(row[0]) for row in cursor.cursor.fetchall()]


@receiver(pre_save, sender=ProgeoLocation)
def _remember_project(sender, instance, raw, using, **kwargs):
    """Remember the project before the save, to warn about moves."""
    if not _active(using, raw) or not instance.pk:
        return
    old = sender.objects.using(using).filter(pk=instance.pk).values_list("project_id", flat=True)
    instance._mirror_old_project = old[0] if old else instance.project_id


@receiver(post_save, sender=ProgeoLocation)
def _mirror_location(sender, instance, created, raw, using, **kwargs):
    if not _active(using, raw):
        return

    old = getattr(instance, "_mirror_old_project", instance.project_id)
    if not created and project_key(old) != project_key(instance.project_id):
        wlog(
            f"ProgeoLocation#{instance.pk} moved from {project_alias(old)} to "
            f"{project_alias(instance.project_id)}: its devices, measurements, alarms, ... stay in the old "
            "database and are not visible in the new project",
            tag="[PROJECT_DB]",
        )

    # A project without a database (no device yet) simply stays in default -
    # the mirror below skips databases that don't exist.
    aliases = _location_aliases(instance.pk)
    _mirror_row(ProgeoLocation, instance.pk, aliases)
    # Its parents along, in the same batch (the FK is checked at its commit): a
    # merge hangs a part under the main project's location, which the part's
    # database didn't have - "Key (parent_location_id)=... is not present".
    for parent in _parent_ids(instance):
        _mirror_row(ProgeoLocation, parent, aliases)


def _parent_ids(location):
    """The ids of `location`'s parent, its parent's parent, ... (in "default")."""
    ids, parent = [], location.parent_location_id
    while parent is not None and parent != location.pk and parent not in ids:
        ids.append(parent)
        parent = (ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(pk=parent)
                  .values_list("parent_location_id", flat=True).first())
    return ids


# Seconds until the second activation pass: other processes keep routing the
# project to default until their list of databases refreshes (60s cache).
ACTIVATION_CATCH_UP_SECONDS = 120


@receiver(post_save, sender=ProgeoDevice)
def _activate_project_on_first_device(sender, instance, raw, using, **kwargs):
    """A device written to default belongs to a project without database
    (project_db_for routed it there): its first device - create the
    database and move the project's rows (activate_project_database). Done
    twice: right away and once every process sees the new database."""
    if not _active(using, raw) or not instance.location_id:
        return
    project_id = ProgeoLocation.objects.using(using).filter(pk=instance.location_id).values_list(
        "project_id", flat=True
    ).first()
    if project_id is None or project_alias(project_id) in existing_project_aliases():
        return
    from progeo.tasks import activate_project_database

    def queue():
        activate_project_database.delay(project_id)
        activate_project_database.apply_async((project_id,), countdown=ACTIVATION_CATCH_UP_SECONDS)

    transaction.on_commit(queue, using=DEFAULT_DB_ALIAS)


@receiver(post_save, sender=ProgeoDevice)
def _forget_device_db_miss(sender, instance, created, using, **kwargs):
    """A new device (in any database): a remembered locate_device miss of
    its hash is wrong now - once committed, so a concurrent lookup can't
    remember the miss again before the row is visible."""
    if created and instance.raw_hash:
        from progeo.helper.project_dbs import forget_device_db_miss

        transaction.on_commit(lambda: forget_device_db_miss(instance.raw_hash), using=using)


@receiver(post_delete, sender=ProgeoLocation)
def _delete_location(sender, instance, using, **kwargs):
    if _active(using):
        _delete_row(ProgeoLocation, instance.pk, [project_alias(instance.project_id)])
