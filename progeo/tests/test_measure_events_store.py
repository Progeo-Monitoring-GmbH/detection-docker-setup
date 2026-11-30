"""Models of the measure-event detection: where they live (project database or
"default") and how they are copied between databases."""

from progeo.helper.project_db_copy import project_filters
from progeo.helper.project_dbs import is_project_model
from progeo.v1.models import (
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
)


def test_event_models_live_in_project_db_and_index_in_default():
    assert is_project_model(ProgeoMeasureEvent) and is_project_model(ProgeoMeasureEventReview)
    assert is_project_model(ProgeoMeasureEventScan)
    assert not is_project_model(ProgeoMeasureEventIndex)
    assert ProgeoMeasureEvent in project_filters(1) and ProgeoMeasureEventScan in project_filters(1)
    assert ProgeoMeasureEventReview in project_filters(1)
