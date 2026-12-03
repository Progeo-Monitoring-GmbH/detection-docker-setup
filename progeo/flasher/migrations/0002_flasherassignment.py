# Written by hand on 2026-12-03 (FlasherAssignment, docs/specs/lua_flasher.md
# section 5) - `makemigrations --check flasher` must report no changes.

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('flasher', '0001_initial'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AlterField(
            model_name='flasheraudit',
            name='action',
            field=models.CharField(choices=[('router_saved', 'Router gespeichert'), ('credentials_stored', 'Zugangsdaten gespeichert'), ('credentials_read', 'Zugangsdaten ausgeliefert'), ('credentials_revealed', 'Zugangsdaten im Admin angezeigt'), ('report_stored', 'Bericht gespeichert'), ('backup_stored', 'Sicherung gespeichert'), ('backup_downloaded', 'Sicherung heruntergeladen'), ('profile_saved', 'Profil gespeichert'), ('profile_deleted', 'Profil gelöscht'), ('profile_read', 'Profil ausgeliefert'), ('profile_revealed', 'Profil im Admin angezeigt'), ('assignment_added', 'Zuweisung angelegt'), ('assignment_removed', 'Zuweisung entfernt')], max_length=32),
        ),
        migrations.CreateModel(
            name='FlasherAssignment',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('include_credentials', models.BooleanField(default=False)),
                ('assigned_at', models.DateTimeField(auto_now_add=True)),
                ('assigned_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL)),
                ('profile', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='assignments', to='flasher.flasherprofile')),
                ('router', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='assignments', to='flasher.routerrecord')),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='flasher_assignments', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'verbose_name': 'assignment',
                'ordering': ('user', '-assigned_at'),
                'constraints': [models.CheckConstraint(condition=models.Q(models.Q(('profile__isnull', False), ('router__isnull', True)), models.Q(('profile__isnull', True), ('router__isnull', False)), _connector='OR'), name='flasher_assignment_profile_xor_router'), models.UniqueConstraint(condition=models.Q(('profile__isnull', False)), fields=('user', 'profile'), name='flasher_assignment_profile_unique'), models.UniqueConstraint(condition=models.Q(('router__isnull', False)), fields=('user', 'router'), name='flasher_assignment_router_unique')],
            },
        ),
    ]
