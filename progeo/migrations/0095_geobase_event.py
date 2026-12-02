# Hand-written: the legacy GeobaseWEB endpoints (progeo/v1/legacy/geobase).

import django.utils.timezone
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('progeo', '0094_alter_usermodulepermissions_options_and_more'),
    ]

    operations = [
        migrations.CreateModel(
            name='GeobaseEvent',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('site', models.CharField(max_length=20)),
                ('station', models.CharField(blank=True, default='', max_length=10)),
                ('kind', models.CharField(choices=[('upload', 'upload'), ('rejected', 'rejected'), ('live', 'live'), ('ack', 'ack'), ('exec', 'exec'), ('wdog', 'wdog'), ('reply', 'reply'), ('config', 'config'), ('import', 'import'), ('error', 'error')], max_length=10)),
                ('name', models.CharField(blank=True, default='', max_length=255)),
                ('remote_ip', models.GenericIPAddressField(blank=True, null=True)),
                ('detail', models.JSONField(blank=True, default=dict)),
                ('created', models.DateTimeField(db_index=True, default=django.utils.timezone.now)),
            ],
            options={
                'indexes': [models.Index(fields=['site', 'kind', '-created'], name='geobase_event_site_kind')],
            },
        ),
    ]
