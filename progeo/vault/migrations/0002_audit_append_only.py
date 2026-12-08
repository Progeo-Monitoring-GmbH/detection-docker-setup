"""The audit log refuses UPDATE and DELETE in the database itself - whatever
issues them: the ORM, the admin, a shell, raw SQL (progeo/vault/audit.py).

PostgreSQL only (the servers and the tests). Only in "default": the project
databases never get the vault's tables (progeo/router.py)."""

from django.db import migrations

CREATE = """
CREATE OR REPLACE FUNCTION vault_audit_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'vault_vaultaudit is append-only: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS vault_audit_append_only ON vault_vaultaudit;
CREATE TRIGGER vault_audit_append_only
    BEFORE UPDATE OR DELETE ON vault_vaultaudit
    FOR EACH ROW EXECUTE FUNCTION vault_audit_append_only();
"""

DROP = """
DROP TRIGGER IF EXISTS vault_audit_append_only ON vault_vaultaudit;
DROP FUNCTION IF EXISTS vault_audit_append_only();
"""


def _run(sql):
    def operation(apps, schema_editor):
        if schema_editor.connection.vendor == "postgresql":
            # params=None: the "%" of RAISE is SQL, no placeholder.
            schema_editor.execute(sql, params=None)

    return operation


class Migration(migrations.Migration):

    dependencies = [
        ('vault', '0001_initial'),
    ]

    operations = [
        migrations.RunPython(_run(CREATE), _run(DROP)),
    ]
