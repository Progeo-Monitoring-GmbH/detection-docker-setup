# Hand-written: Dutch as a location language (ProgeoLocation.Language.DUTCH).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('progeo', '0095_geobase_event'),
    ]

    operations = [
        migrations.AlterField(
            model_name='progeolocation',
            name='language',
            field=models.CharField(blank=True, choices=[('de', 'Deutsch'), ('en', 'English'), ('nl', 'Nederlands')], default='', max_length=8),
        ),
    ]
