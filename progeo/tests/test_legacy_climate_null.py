"""Legacy controllers without a climate sensor must not store fake climate
values (executor.legacy_measurement_fields) and clean_legacy_climate removes
the ones already stored."""
import pytest
from django.core.management import call_command

from progeo.tests import factories as f
from progeo.v1.legacy.executor import (
    PLAUSIBLE_HUMIDITY,
    PLAUSIBLE_TEMPERATURE,
    DataMeasurement,
    legacy_measurement_fields,
    plausible_climate,
)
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


@pytest.mark.parametrize("value, bounds, expected", [
    (-40, PLAUSIBLE_TEMPERATURE, -40.0), (85, PLAUSIBLE_TEMPERATURE, 85.0),
    (0, PLAUSIBLE_HUMIDITY, 0.0), (100, PLAUSIBLE_HUMIDITY, 100.0),
    (-40.1, PLAUSIBLE_TEMPERATURE, None), (85.1, PLAUSIBLE_TEMPERATURE, None),
    (-0.1, PLAUSIBLE_HUMIDITY, None), (100.1, PLAUSIBLE_HUMIDITY, None),
    (float("nan"), PLAUSIBLE_TEMPERATURE, None), ("x", PLAUSIBLE_HUMIDITY, None),
    (None, PLAUSIBLE_TEMPERATURE, None),
])
def test_plausible_climate_bounds(value, bounds, expected):
    assert plausible_climate(value, bounds) == expected


def test_apply_runs_over_several_batches(rows, monkeypatch):
    from progeo.management.commands import clean_legacy_climate

    monkeypatch.setattr(clean_legacy_climate, "BATCH_SIZE", 2)
    device = rows["good"].device
    extra = [f.make_measurement(device, temperature=150.3, humidity=1387.5, project_id=4711) for _ in range(5)]
    call_command("clean_legacy_climate", "--project", "4711", "--apply")
    for row in extra:
        assert stored({"x": row}, "x") == (None, None)
    assert stored(rows, "good") == (22.5, 40.0)
    assert stored(rows, "edge") == (85.0, 100.0)


def test_dry_run_says_counts_are_per_field(rows, capsys):
    call_command("clean_legacy_climate", "--all")
    assert "per field" in capsys.readouterr().out


class TestSplitMode:
    @pytest.fixture
    def calls(self, monkeypatch):
        from progeo.management.commands import clean_legacy_climate as cmd

        calls = []
        monkeypatch.setattr(cmd, "split_enabled", lambda: True)
        monkeypatch.setattr(cmd, "existing_project_aliases", lambda refresh=False: ["db_4711", "db_4712"])
        monkeypatch.setattr(cmd, "project_alias", lambda project: f"db_{project}")
        monkeypatch.setattr(cmd, "register_project_db", lambda alias: None)
        monkeypatch.setattr(cmd, "release_connection", lambda alias: None)
        monkeypatch.setattr(
            cmd, "clean_database",
            lambda database, field, bounds, project_ids=None, apply=False: calls.append((database, project_ids)) or 0,
        )
        return calls

    def test_all_reaches_default_and_every_project_db(self, calls):
        call_command("clean_legacy_climate", "--all")
        assert {database for database, _ in calls} == {"default", "db_4711", "db_4712"}

    def test_project_reaches_default_and_only_its_db(self, calls, capsys):
        call_command("clean_legacy_climate", "--project", "4712", "9999")
        assert {database for database, _ in calls} == {"default", "db_4712"}
        assert "keine Datenbank für Projekt 9999" in capsys.readouterr().out
