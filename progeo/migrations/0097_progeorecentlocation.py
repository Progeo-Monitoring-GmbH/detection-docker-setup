# Hand-written: the locations a user visited last (ProgeoRecentLocation).

import django.db.models.deletion
import django.utils.timezone
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('progeo', '0096_progeolocation_language_nl'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='ProgeoRecentLocation',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('visited', models.DateTimeField(default=django.utils.timezone.now)),
                ('location', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='+', to='progeo.progeolocation')),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='+', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'ordering': ['-visited', '-id'],
                'indexes': [models.Index(fields=['user', '-visited'], name='progeo_recent_user_visited')],
                'constraints': [models.UniqueConstraint(fields=('user', 'location'), name='progeo_recent_user_location')],
            },
        ),
    ]
