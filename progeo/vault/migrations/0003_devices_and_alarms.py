"""Known devices, decoy items and the alarm entries of the audit log
(progeo/vault/activity.py). Written by hand."""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('vault', '0002_audit_append_only'),
    ]

    operations = [
        migrations.CreateModel(
            name='VaultDevice',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('device_hash', models.CharField(max_length=64)),
                ('client', models.CharField(blank=True, default='', max_length=16)),
                ('user_agent', models.CharField(blank=True, default='', max_length=255)),
                ('first_seen_at', models.BigIntegerField()),
                ('last_seen_at', models.BigIntegerField()),
                ('first_ip', models.CharField(blank=True, default='', max_length=64)),
                ('last_ip', models.CharField(blank=True, default='', max_length=64)),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='vault_devices', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'verbose_name': 'known device',
            },
        ),
        migrations.AddConstraint(
            model_name='vaultdevice',
            constraint=models.UniqueConstraint(fields=('user', 'device_hash'), name='vault_device_unique'),
        ),
        migrations.AddField(
            model_name='vaultsession',
            name='device',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='sessions', to='vault.vaultdevice'),
        ),
        migrations.AddField(
            model_name='vaultitem',
            name='decoy',
            field=models.BooleanField(default=False),
        ),
        migrations.AlterField(
            model_name='vaultaudit',
            name='action',
            field=models.CharField(choices=[('keys_enrolled', 'keys created'), ('keys_reset', 'keys reset'), ('password_changed', 'master password changed'), ('unlocked', 'vault unlocked'), ('unlock_failed', 'wrong master password'), ('unlock_locked', 'locked after wrong master passwords'), ('locked', 'vault locked'), ('sessions_revoked', 'sessions revoked'), ('vault_created', 'vault created'), ('vault_renamed', 'vault renamed'), ('vault_deleted', 'vault deleted'), ('vault_lost', 'vault lost (no one holds its key)'), ('vault_rotated', 'vault key rotated'), ('member_added', 'member added'), ('member_key_granted', 'vault key handed to member'), ('member_role_changed', 'role changed'), ('member_removed', 'member removed'), ('item_created', 'item created'), ('item_updated', 'item changed'), ('item_deleted', 'item deleted'), ('item_secret_read', 'secret fetched'), ('alert_bulk_read', 'alarm: many secrets fetched'), ('alert_decoy_read', 'alarm: secret of a decoy fetched'), ('denied', 'refused')], db_index=True, max_length=32),
        ),
    ]
