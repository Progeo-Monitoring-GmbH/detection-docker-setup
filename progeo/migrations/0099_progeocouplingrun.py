# Hand-written: the Ankopplung runs (Job 1) of the geologger sections (ProgeoCouplingRun).

import django.contrib.postgres.fields
import django.db.models.deletion
from django.db import migrations, models

import progeo.helper.json_encoder


class Migration(migrations.Migration):

    dependencies = [
        ('progeo', '0098_alter_usermodulepermissions_options'),
    ]

    operations = [
        migrations.CreateModel(
            name='ProgeoCouplingRun',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('measured', models.DateTimeField()),
                ('eigenpotenzial', django.contrib.postgres.fields.ArrayField(base_field=models.IntegerField(), blank=True, default=list, size=None)),
                ('wirkpotenzial', django.contrib.postgres.fields.ArrayField(base_field=models.IntegerField(), blank=True, default=list, size=None)),
                ('raw_data', models.JSONField(blank=True, default=dict, encoder=progeo.helper.json_encoder.LegacyJSONEncoder)),
                ('created', models.DateTimeField(auto_now_add=True)),
                ('device', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='coupling_runs', to='progeo.progeodevice')),
            ],
            options={
                'ordering': ['-measured', '-id'],
                'indexes': [models.Index(fields=['device', '-measured'], name='progeo_coupling_device_time')],
            },
        ),
    ]
