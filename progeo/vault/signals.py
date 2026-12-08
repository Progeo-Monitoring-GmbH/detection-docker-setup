"""Offboarding: what happens to the vaults when a user is deactivated or
deleted - without anyone having to remember the password manager.

- Deactivated: every unlocked session ends at once. The memberships stay
  (the user may come back); a deactivated user cannot log in, so nothing is
  handed out.
- Deleted: the memberships go with the user (CASCADE). The shared vaults the
  user held the key of are marked for a rotation first - the key may have
  been kept."""

from django.contrib.auth.models import User
from django.db.models.signals import post_save, pre_delete
from django.dispatch import receiver

from progeo.router import ProjectRouter
from progeo.vault.common import DB
from progeo.vault.models import Vault, VaultMember, VaultSession


def _the_real_user(using):
    """Users are mirrored into the project databases (helper/project_db_signals.py):
    only the row in "default" is the user."""
    return using is None or ProjectRouter.default_only_db(using)


@receiver(post_save, sender=User, dispatch_uid="vault_user_deactivated")
def _end_sessions_of_deactivated_user(sender, instance, created, using=None, **kwargs):
    if not created and not instance.is_active and _the_real_user(using):
        VaultSession.objects.using(DB).filter(user_id=instance.pk).delete()


@receiver(pre_delete, sender=User, dispatch_uid="vault_user_deleted")
def _mark_vaults_of_deleted_user(sender, instance, using=None, **kwargs):
    if not _the_real_user(using):
        return
    held = VaultMember.objects.using(DB).filter(user_id=instance.pk, vault__kind=Vault.Kind.SHARED).exclude(wrapped_key="")
    Vault.objects.using(DB).filter(pk__in=held.values("vault_id")).update(rotation_required=True)
