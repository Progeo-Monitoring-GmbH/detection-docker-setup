# The measuring modules (werk/modules.py, werk/module_access.py): their
# inventory (MeasuringModule), the QR codes on them (ModuleLoginCode) and who
# holds which (ModuleReservation); every site measurement and production entry
# points at its module. Written by hand in one file.
#
# SiteMeasurement.device_id (a CharField) becomes the FK `device` in the same
# column: the old values are moved aside (device_old), a module is made for
# each, the FK filled, the old column dropped.
#
# atomic = False: PostgreSQL refuses to ALTER a table with pending trigger
# events in the same transaction ("pending trigger events") - here the rows
# written by the data step. So each operation commits by itself; the data
# step is atomic on its own.

import re

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

NAME_PREFIX = "XIAO-R-"
DEVICE_ID = re.compile(r"[0-9A-F]{4,16}")
LEGACY_NOTE = "Aus Altdaten übernommen: keine gültige Modul-ID."


def _normalize(value):
    """As werk/modules.normalize_device_id (copied: a migration keeps its own)."""
    value = str(value or "").strip().upper()
    if value.startswith(NAME_PREFIX):
        value = value[len(NAME_PREFIX):]
    return value if DEVICE_ID.fullmatch(value) else None


def modules_from_measurements(apps, schema_editor):
    """A module for each device ID of the site measurements, filled from its newest measurement."""
    db = schema_editor.connection.alias
    MeasuringModule = apps.get_model("werk", "MeasuringModule")
    SiteMeasurement = apps.get_model("werk", "SiteMeasurement")
    measurements = SiteMeasurement.objects.using(db)
    # One module may be spelled several ways ("a1b2c3", "XIAO-R-A1B2C3").
    spellings = {}
    for old in measurements.values_list("device_old", flat=True).distinct().order_by():
        device_id = _normalize(old)
        legacy = device_id is None
        if legacy:
            # Kept as it was (or "UNBEKANNT" for nothing): its measurements stay apart.
            device_id = (old or "").strip()[:16] or "UNBEKANNT"
        entry = spellings.setdefault(device_id, {"olds": [], "legacy": True})
        entry["olds"].append(old)
        entry["legacy"] = entry["legacy"] and legacy
    for device_id, entry in spellings.items():
        rows = measurements.filter(device_old__in=entry["olds"])
        newest = rows.order_by("-measured_at", "-pk").first()
        oldest = rows.order_by("measured_at", "pk").first()
        geraet = newest.payload.get("geraet") if isinstance(newest.payload, dict) else None
        geraet = geraet if isinstance(geraet, dict) else {}
        battery = geraet.get("vbat_mv")
        MeasuringModule.objects.using(db).create(
            device_id=device_id,
            notes=LEGACY_NOTE if entry["legacy"] else "",
            firmware=str(geraet.get("fw") or "")[:32],
            battery_mv=battery if isinstance(battery, int) and not isinstance(battery, bool) and battery >= 0
            else None,
            first_seen_at=oldest.measured_at,
            last_seen_at=newest.measured_at,
            last_user_id=newest.user_id,
        )
        rows.update(device_id=device_id)


def measurements_back(apps, schema_editor):
    """Reverse: the module's ID back into the plain column."""
    db = schema_editor.connection.alias
    SiteMeasurement = apps.get_model("werk", "SiteMeasurement")
    SiteMeasurement.objects.using(db).update(device_old=models.F("device_id"))


class Migration(migrations.Migration):
    atomic = False

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("werk", "0003_production_entry_tag"),
    ]

    operations = [
        # ------------------------------------------------------------ the inventory
        migrations.CreateModel(
            name="MeasuringModule",
            fields=[
                ("id", models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("device_id", models.CharField(max_length=16, unique=True)),
                ("name", models.CharField(blank=True, default="", max_length=100)),
                ("hardware", models.CharField(blank=True, default="", max_length=64)),
                ("use", models.CharField(blank=True, choices=[("werk", "Werk"), ("baustelle", "Baustelle")],
                                         default="", max_length=10)),
                ("notes", models.TextField(blank=True, default="")),
                ("firmware", models.CharField(blank=True, default="", max_length=32)),
                ("battery_mv", models.PositiveIntegerField(blank=True, null=True)),
                ("first_seen_at", models.DateTimeField(blank=True, null=True)),
                ("last_seen_at", models.DateTimeField(blank=True, null=True)),
                ("retired_at", models.DateTimeField(blank=True, null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("created_by", models.ForeignKey(blank=True, null=True,
                                                 on_delete=django.db.models.deletion.SET_NULL,
                                                 related_name="+", to=settings.AUTH_USER_MODEL)),
                ("last_user", models.ForeignKey(blank=True, null=True,
                                                on_delete=django.db.models.deletion.SET_NULL,
                                                related_name="+", to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ["device_id"]},
        ),
        # ------------------------------------------------------------ QR codes, reservations
        migrations.CreateModel(
            name="ModuleLoginCode",
            fields=[
                ("id", models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("token_hash", models.CharField(max_length=64, unique=True)),
                ("label", models.CharField(blank=True, default="", max_length=100)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("last_used_at", models.DateTimeField(blank=True, null=True)),
                ("revoked_at", models.DateTimeField(blank=True, null=True)),
                ("device", models.ForeignKey(db_column="device_id", on_delete=django.db.models.deletion.CASCADE,
                                             related_name="login_codes", to="werk.measuringmodule",
                                             to_field="device_id")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="+",
                                           to=settings.AUTH_USER_MODEL)),
                ("created_by", models.ForeignKey(blank=True, null=True,
                                                 on_delete=django.db.models.deletion.SET_NULL,
                                                 related_name="+", to=settings.AUTH_USER_MODEL)),
            ],
            options={
                "ordering": ["-pk"],
                "constraints": [
                    models.UniqueConstraint(condition=models.Q(("revoked_at__isnull", True)), fields=("device",),
                                            name="werk_module_code_active_unique"),
                ],
            },
        ),
        migrations.CreateModel(
            name="ModuleReservation",
            fields=[
                ("id", models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("reserved_at", models.DateTimeField()),
                ("seen_at", models.DateTimeField()),
                ("device", models.OneToOneField(db_column="device_id",
                                                on_delete=django.db.models.deletion.CASCADE,
                                                related_name="reservation", to="werk.measuringmodule",
                                                to_field="device_id")),
                ("user", models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name="+",
                                              to=settings.AUTH_USER_MODEL)),
            ],
        ),
        # ------------------------------------------------------------ production entries
        migrations.AddField(
            model_name="productionentry",
            name="messmodul",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT,
                                    related_name="production_entries", to="werk.measuringmodule",
                                    to_field="device_id"),
        ),
        # ------------------------------------------------------------ site measurements: device_id -> FK
        migrations.RenameField(model_name="sitemeasurement", old_name="device_id", new_name="device_old"),
        # Nullable for the way back (measurements_back fills it before it is required again).
        migrations.AlterField(
            model_name="sitemeasurement",
            name="device_old",
            field=models.CharField(max_length=16, null=True),
        ),
        migrations.AddField(
            model_name="sitemeasurement",
            name="device",
            field=models.ForeignKey(db_column="device_id", null=True,
                                    on_delete=django.db.models.deletion.PROTECT,
                                    related_name="site_measurements", to="werk.measuringmodule",
                                    to_field="device_id"),
        ),
        migrations.RunPython(modules_from_measurements, measurements_back, atomic=True),
        migrations.RemoveField(model_name="sitemeasurement", name="device_old"),
        migrations.AlterField(
            model_name="sitemeasurement",
            name="device",
            field=models.ForeignKey(db_column="device_id", on_delete=django.db.models.deletion.PROTECT,
                                    related_name="site_measurements", to="werk.measuringmodule",
                                    to_field="device_id"),
        ),
    ]
