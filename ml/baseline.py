"""Phase 1 of docs/specs/measure_events_nn.md: the baseline the leak network has to beat - gradient
boosting (scikit-learn's HistGradientBoostingClassifier) on the rule features of the scenes
(python manage.py export_measure_events --scenes), one row per rated sensor.

    python ml/baseline.py ./scenes                      # leak, 5-fold by location
    python ml/baseline.py ./scenes --class box --out metrics.json
    python ml/baseline.py ./pretrain --pseudo-labels    # no ratings yet: a smoke test only

A row is a rated sensor of a scene: the event's rule features, the sensor's evidence (its rise
over its noise and thresholds), its role, a little of its neighbourhood (the rise of the sensors
within two spacings over its own) and the device (product, pulldown, sensor count). Its label
is the sensor's target for the class (the reviewers' levels, training.sensor_target):
positive from 0.5 on, weighted by its certainty - a class nobody rated gives no row.

Measured on held-out locations (GroupKFold over the training part) and on the evaluation set
(never trained on), against the rule score of the class: average precision (PR-AUC), the
model's and the rules'. --pseudo-labels takes the rules' predicted class as the label of the
event's sensors - it only shows that the pipeline runs (the model then learns the rules back),
never a result."""

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score
from sklearn.model_selection import GroupKFold

# Rows of a class below this: no metrics (too few to tell anything).
MIN_ROWS = 20
MIN_POSITIVES = 5
# Neighbours "near" a sensor: within this many spacings (the median nearest-neighbour distance).
NEAR_SPACINGS = 2.0


def _number(value):
    """A finite float, else NaN (booleans as 0/1, anything else NaN)."""
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, int | float) and math.isfinite(value):
        return float(value)
    return float("nan")


def _near_rise(scene, spacing):
    """Per sensor the median rise (over its noise) of the placed sensors within NEAR_SPACINGS
    spacings over its own - a funnel's neighbours rise less, an area's alike. NaN unplaced."""
    start, end = scene["start"].astype(np.float64), scene["end"].astype(np.float64)
    middle = np.where(np.isnan(end), start, (start + end) / 2)
    rise = scene["evidence"][:, 0] / np.maximum(scene["evidence"][:, 1], 1e-6)
    out = np.full(len(rise), np.nan)
    if not spacing or not np.isfinite(spacing):
        return out
    placed = np.isfinite(middle).all(axis=1)
    distance = np.hypot(*(middle[:, None, :] - middle[None, :, :]).transpose(2, 0, 1)) / spacing
    for sensor in np.flatnonzero(placed):
        near = placed & (distance[sensor] <= NEAR_SPACINGS) & (np.arange(len(rise)) != sensor)
        if near.any() and rise[sensor] != 0 and np.isfinite(rise[near]).any():
            out[sensor] = float(np.nanmedian(rise[near])) / rise[sensor]
    return out


def load(scenes_dir: Path, klass: str, pseudo: bool):
    """(X, y, weight, groups, evaluation, rule_score, feature_names) - a row per labelled sensor."""
    lines = (scenes_dir / "scenes.jsonl").read_text(encoding="utf-8").splitlines()
    header = json.loads(lines[0])["format"]
    classes = header["classes"]
    if klass not in classes:
        raise SystemExit(f"unknown class {klass} - one of {', '.join(classes)}")
    column = classes.index(klass)
    metas = [json.loads(line) for line in lines[1:]]
    feature_keys = sorted({key for meta in metas for key, value in (meta["features"] or {}).items()
                           if isinstance(value, int | float | bool) or value is None})
    products = sorted({meta["product"] or "unknown" for meta in metas})
    names = ([f"event.{key}" for key in feature_keys]
             + ["sensor.rise_over_noise", "sensor.rise_over_founder_threshold",
                "sensor.rise_over_recruit_threshold", "sensor.role", "sensor.near_rise"]
             + ["device.log_pulldown", "device.log_sensors"] + [f"product.{name}" for name in products])
    rows, labels, weights, groups, evaluation, rule = [], [], [], [], [], []
    for meta in metas:
        with np.load(scenes_dir / meta["file"]) as arrays:
            scene = {key: arrays[key] for key in ("target", "weight", "evidence", "role", "start", "end")}
        if pseudo:  # the rules' class on the event's sensors - a smoke test, never a result
            target = np.where(scene["role"] > 0, float(meta["predicted"] == klass), np.nan)
            weight = (scene["role"] > 0).astype(float)
        else:
            target, weight = scene["target"][:, column], scene["weight"][:, column]
        labelled = np.flatnonzero(np.isfinite(target) & (weight > 0))
        if not len(labelled):
            continue
        event = [_number((meta["features"] or {}).get(key)) for key in feature_keys]
        device = [math.log10(meta["pulldown_ohm"]) if meta.get("pulldown_ohm") else float("nan"),
                  math.log10(max(meta["sensors"], 1))]
        product = [float((meta["product"] or "unknown") == name) for name in products]
        near = _near_rise(scene, meta.get("spacing"))
        rise, noise, founder, recruit = scene["evidence"].T.astype(np.float64)
        with np.errstate(divide="ignore", invalid="ignore"):
            sensor = np.stack([rise / noise, rise / founder, rise / recruit, scene["role"].astype(float), near], 1)
        for pair in labelled:
            rows.append(event + list(sensor[pair]) + device + product)
            labels.append(int(target[pair] >= 0.5))
            weights.append(float(weight[pair]))
            groups.append(meta.get("location_id") or f"project-{meta['project_id']}")
            evaluation.append(bool(meta.get("evaluation")))
            rule.append(_number((meta.get("scores") or {}).get(klass)))
    X = np.array(rows, dtype=np.float64).reshape(len(rows), len(names))
    X[~np.isfinite(X)] = np.nan  # infinities of the ratios: unknown
    return (X, np.array(labels), np.array(weights), np.array([str(g) for g in groups]),
            np.array(evaluation, dtype=bool), np.array(rule), names)


def _average_precision(y, score, weight):
    known = np.isfinite(score)
    if known.sum() < MIN_ROWS or y[known].sum() < MIN_POSITIVES or y[known].sum() == known.sum():
        return None
    return float(average_precision_score(y[known], score[known], sample_weight=weight[known]))


class _Model:
    """The gradient boosting on the columns that vary in the rows it is fitted on - a column with
    fewer than two distinct values (a feature no event of these has) carries nothing, and
    scikit-learn's binning fails on it."""

    def fit(self, X, y, sample_weight):
        self.columns = np.array([len(np.unique(column[np.isfinite(column)])) >= 2 for column in X.T], dtype=bool)
        self.model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15,
                                                    min_samples_leaf=10, l2_regularization=1.0, random_state=0)
        self.model.fit(X[:, self.columns], y, sample_weight=sample_weight)
        return self

    def predict_proba(self, X):
        return self.model.predict_proba(X[:, self.columns])


def run(scenes_dir: Path, klass: str, folds: int, pseudo: bool) -> dict:
    X, y, weight, groups, evaluation, rule, names = load(scenes_dir, klass, pseudo)
    result = {"class": klass, "pseudo_labels": pseudo, "rows": len(y), "positives": int(y.sum()),
              "locations": len(set(groups)), "evaluation_rows": int(evaluation.sum()),
              "features": len(names)}
    train = ~evaluation
    if train.sum() < MIN_ROWS or len(set(y[train])) < 2:
        result["note"] = "too few labelled sensors outside the evaluation set to train"
        return result

    # held-out locations: out-of-fold scores of the training part
    splits = min(folds, len(set(groups[train])))
    if splits >= 2:
        oof = np.full(int(train.sum()), np.nan)
        Xt, yt, wt, gt = X[train], y[train], weight[train], groups[train]
        for fit, held in GroupKFold(n_splits=splits).split(Xt, yt, gt):
            if len(set(yt[fit])) < 2:
                continue
            model = _Model().fit(Xt[fit], yt[fit], sample_weight=wt[fit])
            oof[held] = model.predict_proba(Xt[held])[:, 1]
        result["cross_validation"] = {
            "folds": splits,
            "model_ap": _average_precision(yt, oof, wt),
            "rules_ap": _average_precision(yt, rule[train], wt),
        }

    # the evaluation set: trained on everything else
    model = _Model().fit(X[train], y[train], sample_weight=weight[train])
    if evaluation.any():
        score = model.predict_proba(X[evaluation])[:, 1]
        result["evaluation_set"] = {
            "model_ap": _average_precision(y[evaluation], score, weight[evaluation]),
            "rules_ap": _average_precision(y[evaluation], rule[evaluation], weight[evaluation]),
        }
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("scenes", type=Path, help="Directory of the scene export (scenes.jsonl, scenes/).")
    parser.add_argument("--class", dest="klass", default="leak", help="The class to learn (default: leak).")
    parser.add_argument("--folds", type=int, default=5, help="Folds of the cross-validation by location.")
    parser.add_argument("--pseudo-labels", action="store_true",
                        help="The rules' class as labels - a smoke test without ratings, never a result.")
    parser.add_argument("--out", type=Path, help="Also write the metrics as JSON here.")
    args = parser.parse_args(argv)
    result = run(args.scenes, args.klass, args.folds, args.pseudo_labels)
    text = json.dumps(result, indent=2)
    sys.stdout.write(text + "\n")
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
