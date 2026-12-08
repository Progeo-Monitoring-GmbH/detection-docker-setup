from django.apps import AppConfig


class VaultConfig(AppConfig):
    """The company password manager (docs/specs/password_manager.md): vaults
    of encrypted credentials, shared between users by role. Zero knowledge -
    every secret is encrypted and decrypted in the user's client; the server
    stores ciphertext, public keys and who may fetch what, and never holds a
    key that opens any of it. ProGeo's own data - kept in "default" only
    (progeo/router.py). Loaded only with VAULT_ENABLED (django.env)."""

    name = "progeo.vault"
    label = "vault"
    verbose_name = "Password manager"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self):
        # Offboarding: a deactivated or deleted user (signals.py).
        from progeo.vault import signals  # noqa: F401
