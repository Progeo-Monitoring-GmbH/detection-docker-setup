"""How far the training data of the leak model has come (docs/specs/measure_events_nn.md) - the
figures at the top of /staff/measure-events/ (GET /v1/measure-events/training/):

- rated sensors: distinct (event, sensor) with a rating, per class with how many are
  "Definitiv" (every reviewer 100) and "Ausgeschlossen" (every reviewer 0);
- the evaluation set (training.in_evaluation_set): its events with one reviewer and with
  EVALUATION_REVIEWERS;
- agreement: of the classes rated by two or more reviewers on one sensor, the pairs of
  reviewers whose levels lie at most AGREE_WITHIN apart;
- the goals the figures are measured against (training.*_GOAL).

A whole-event review (sensor NULL, from before the rating per sensor) counts for each of the
event's sensors, unless the reviewer rated that sensor itself (as scenes._targets)."""

from collections import defaultdict
from itertools import combinations

from django.db.models import BooleanField, CharField, ExpressionWrapper, Q, Value
from django.db.models.functions import MD5, Cast, Concat, Substr

from progeo.helper.project_dbs import map_databases
from progeo.v1.models import ProgeoMeasureEvent, ProgeoMeasureEventIndex, ProgeoMeasureEventReview

from .params import CLASSES
from .store import events_db
from .training import (
    EVALUATION_GOAL,
    EVALUATION_PREFIX,
    EVALUATION_REVIEWERS,
    LEAK_DEFINITE_GOAL,
    LEAK_SENSORS_GOAL,
)

# Two reviewers agree on a class when their levels lie at most this far apart (one step).
AGREE_WITHIN = 25


def with_evaluation(rows):
    """Index rows annotated with `evaluation`: in the evaluation set - the hash of
    training.in_evaluation_set in SQL (md5("<project_id>:<event_id>") below EVALUATION_PREFIX)."""
    key = Concat(Cast("project_id", CharField()), Value(":"), Cast("event_id", CharField()))
    return rows.annotate(evaluation_hash=Substr(MD5(key), 1, len(EVALUATION_PREFIX))).annotate(
        evaluation=ExpressionWrapper(Q(evaluation_hash__lt=EVALUATION_PREFIX), output_field=BooleanField()))


def _sensor_ratings(alias):
    """{(alias, event, sensor): {user: {class: level}}} of a database's review rows."""
    rows = list(ProgeoMeasureEventReview.objects.using(alias)
                .values_list("event_id", "user_id", "sensor_order", "ratings"))
    whole = {event for event, _, order, _ in rows if order is None}
    orders = dict(ProgeoMeasureEvent.objects.using(alias).filter(pk__in=whole)
                  .values_list("pk", "sensor_orders")) if whole else {}
    sensors = defaultdict(dict)
    for event, user, order, ratings in rows:  # whole-event reviews first: a sensor's own replaces them
        if order is None:
            for sensor in orders.get(event, []):
                sensors[(alias, event, sensor)].setdefault(("user", user), ratings)
    for event, user, order, ratings in rows:
        if order is not None:
            sensors[(alias, event, order)][("user", user)] = ratings
    return sensors


def training_stats() -> dict:
    """The figures of the module docstring."""
    projects = ProgeoMeasureEventIndex.objects.filter(review_count__gt=0).values_list("project_id", flat=True)
    # one query per database (without the split all projects share "default")
    aliases = sorted({events_db(project) for project in set(projects)})
    sensors = {}
    for part in map_databases(_sensor_ratings, aliases):
        sensors.update(part)

    classes = {klass: {"sensors": 0, "definite": 0, "excluded": 0} for klass in CLASSES}
    agreement = {"pairs": 0, "agree": 0, "leak_pairs": 0, "leak_agree": 0}
    reviewers = set()
    for by_user in sensors.values():
        reviewers.update(user for _, user in by_user if user is not None)
        for klass in CLASSES:
            levels = [ratings[klass] for ratings in by_user.values() if klass in ratings]
            if not levels:
                continue
            classes[klass]["sensors"] += 1
            classes[klass]["definite"] += all(level == 100 for level in levels)
            classes[klass]["excluded"] += all(level == 0 for level in levels)
            for a, b in combinations(levels, 2):
                agree = abs(a - b) <= AGREE_WITHIN
                agreement["pairs"] += 1
                agreement["agree"] += agree
                if klass == "leak":
                    agreement["leak_pairs"] += 1
                    agreement["leak_agree"] += agree

    evaluation = with_evaluation(ProgeoMeasureEventIndex.objects.all()).filter(evaluation=True)
    return {
        "rated_sensors": len(sensors),
        "reviewers": len(reviewers),
        "classes": classes,
        "agreement": agreement,
        "evaluation": {
            "events": evaluation.count(),
            "started": evaluation.filter(review_count__gte=1).count(),
            "complete": evaluation.filter(review_count__gte=EVALUATION_REVIEWERS).count(),
        },
        "goals": {"leak_sensors": LEAK_SENSORS_GOAL, "leak_definite": LEAK_DEFINITE_GOAL,
                  "evaluation_complete": EVALUATION_GOAL},
    }
