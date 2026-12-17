from django.db import migrations, models

KINDS = [('lua', 'LUA (microBOX)'), ('m5', 'M5Stack'), ('lcd349', 'ESP32-S3 LCD 3.49 (Rx)')]


class Migration(migrations.Migration):

    dependencies = [
        ('flasher', '0005_alter_flasheraudit_action'),
    ]

    operations = [
        migrations.AlterField(
            model_name='flasherprofile',
            name='kind',
            field=models.CharField(choices=KINDS, max_length=8),
        ),
        migrations.AlterField(
            model_name='flasherprofileversion',
            name='kind',
            field=models.CharField(choices=KINDS, max_length=8),
        ),
    ]
