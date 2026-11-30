"""Legacy controllers without a climate sensor must not store fake climate
values (executor.legacy_measurement_fields) and clean_legacy_climate removes
the ones already stored."""
import pytest
from django.core.management import call_command

from progeo.tests import factories as f
from progeo.v1.legacy.executor import DataMeasurement, legacy_measurement_fields
from progeo.v1.models import Account, ProgeoMeasurement


def parsed(m_temp, m_hum):
    return DataMeasurement(
        project_id=4711, m_headerlines=0, m_filetype=0, m_points=0, m_type=0, m_stv=0, m_date=0, start=0,
        voltage=0, m_i=0, m_u=0, m_aux=0, m_temp=m_temp, m_hum=m_hum, m_pres=0, mbyte=0, alert=0, faul=0,
        error=0, status=0, rbyte=0, abyte=0, bbyte=0, mac345=0, samples=[],
    )


@pytest.mark.parametrize("raw_temp, raw_hum", [(0, 0), (0, 14), (14, 14)])
def test_empty_header_fields_store_nothing(raw_temp, raw_hum):
    fields = legacy_measurement_fields(parsed(raw_temp, raw_hum))
    assert fields["temperature"] is None
    assert fields["humidity"] is None
    assert fields["raw_data"]["m_temp"] == raw_temp  # raw value kept for audit
    assert fields["raw_data"]["m_hum"] == raw_hum


def test_plausible_values_are_kept():
    fields = legacy_measurement_fields(parsed(2928, 3967))  # ~25 degC, ~40 %
    assert 20 < fields["temperature"] < 30
    assert 35 < fields["humidity"] < 45


def test_each_field_is_judged_on_its_own():
    fields = legacy_measurement_fields(parsed(2928, 0))
    assert 20 < fields["temperature"] < 30
    assert fields["humidity"] is None
    fields = legacy_measurement_fields(parsed(0, 3967))
    assert fields["temperature"] is None
    assert 35 < fields["humidity"] < 45


@pytest.fixture
def rows():
    account = Account.objects.using(f.DB).get(pk=1)
    device = f.make_device(f.make_location(account, project_id=4711), project_id=4711)
    values = {
        "fake": (150.3, 1387.5), "mixed": (22.5, 1162.0), "good": (22.5, 40.0),
        "none": (None, None), "edge": (85.0, 100.0), "cold": (-41.0, -1.0),
    }
    return {
        name: f.make_measurement(device, temperature=t, humidity=h, project_id=4711)
        for name, (t, h) in values.items()
    }


def stored(rows, name):
    row = ProgeoMeasurement.objects.using(f.DB).get(pk=rows[name].pk)
    return row.temperature, row.humidity


def test_dry_run_changes_nothing_and_reports(rows, capsys):
    call_command("clean_legacy_climate", "--project", "4711")
    out = capsys.readouterr().out
    assert "temperature: 2" in out and "humidity: 3" in out
    assert stored(rows, "fake") == (150.3, 1387.5)


def test_apply_nulls_only_implausible_values(rows):
    call_command("clean_legacy_climate", "--project", "4711", "--apply")
    assert stored(rows, "fake") == (None, None)
    assert stored(rows, "mixed") == (22.5, None)
    assert stored(rows, "good") == (22.5, 40.0)
    assert stored(rows, "none") == (None, None)
    assert stored(rows, "edge") == (85.0, 100.0)
    assert stored(rows, "cold") == (None, None)


def test_other_project_is_untouched(rows):
    call_command("clean_legacy_climate", "--project", "9999", "--apply")
    assert stored(rows, "fake") == (150.3, 1387.5)


def test_null_climate_serializes(rows):
    from progeo.v1.serializers.measurements import ProgeoMeasurementSerializer

    row = ProgeoMeasurement.objects.using(f.DB).get(pk=rows["none"].pk)
    data = ProgeoMeasurementSerializer(row).data
    assert data["id"] == row.pk  # renders without temperature/humidity (not serialized)


def test_admin_list_renders_null_climate(rows):
    from django.contrib import admin

    from progeo.v1.models import ProgeoMeasurement as Model

    model_admin = admin.site._registry[Model]
    row = ProgeoMeasurement.objects.using(f.DB).get(pk=rows["none"].pk)
    for name in model_admin.list_display:
        value = getattr(model_admin, name)(row) if hasattr(model_admin, name) else getattr(row, name, None)
        str(value() if callable(value) else value)
