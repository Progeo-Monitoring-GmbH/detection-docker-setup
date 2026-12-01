"""ml/baseline.py on a small synthetic scene export: the label follows one rule feature."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest

pytest.importorskip("sklearn")
sys.path.insert(0, str(Path(__file__).parent))
import baseline

CLASSES = ["leak", "step", "box", "spike", "overlay", "none", "corrupt"]


def write_scenes(directory: Path, count=120, sensors=6, seed=0, rated=True):
    """Scenes whose leak label is 1 where the event's funnel_score is high - the rules' leak score
    follows it only roughly. Every fifth scene in the evaluation set."""
    rng = np.random.default_rng(seed)
    (directory / "scenes").mkdir(parents=True)
    lines = [json.dumps({"format": {"classes": CLASSES}, "detector_version": "test"})]
    for n in range(count):
        funnel = float(rng.uniform(0, 1))
        leak = funnel > 0.5
        target = np.full((sensors, len(CLASSES)), np.nan, np.float32)
        weight = np.zeros((sensors, len(CLASSES)), np.float32)
        if rated:
            target[:3, 0] = float(leak)
            weight[:3, 0] = 1.0
        np.savez_compressed(
            directory / f"scenes/{n}.npz",
            target=target, weight=weight,
            evidence=np.column_stack([rng.uniform(5, 50, sensors), np.ones(sensors), np.full(sensors, 6.0),
                                      np.full(sensors, 3.0)]).astype(np.float32),
            role=np.array([2, 2, 1, 0, 0, 0], np.int8)[:sensors],
            start=np.column_stack([np.arange(sensors), np.zeros(sensors)]).astype(np.float32),
            end=np.full((sensors, 2), np.nan, np.float32),
        )
        lines.append(json.dumps({
            "file": f"scenes/{n}.npz", "project_id": 1, "event_id": n, "location_id": n % 15,
            "product": "smartex mx" if n % 2 else "smartex dm", "pulldown_ohm": 100000, "sensors": sensors,
            "spacing": 1.0, "predicted": "leak" if rng.uniform() < 0.5 + 0.3 * (funnel - 0.5) else "box",
            "scores": {"leak": float(np.clip(funnel + rng.normal(0, 0.4), 0, 1))},
            "features": {"funnel_score": funnel, "n_sensors": 3, "complete": True, "decay_r2": None},
            "evaluation": n % 5 == 0,
        }))
    (directory / "scenes.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return directory


def test_the_baseline_learns_the_feature_and_keeps_the_evaluation_set_apart(tmp_path):
    result = baseline.run(write_scenes(tmp_path), "leak", folds=5, pseudo=False)
    assert result["rows"] == 360 and result["evaluation_rows"] == 72 and result["locations"] == 15
    cv, held = result["cross_validation"], result["evaluation_set"]
    assert cv["folds"] == 5 and cv["model_ap"] > 0.95
    assert held["model_ap"] > 0.95 and held["model_ap"] > held["rules_ap"]


def test_rows_only_where_a_class_was_rated(tmp_path):
    result = baseline.run(write_scenes(tmp_path), "box", folds=5, pseudo=False)
    assert result["rows"] == 0 and "too few" in result["note"]


def test_pseudo_labels_run_without_ratings(tmp_path):
    result = baseline.run(write_scenes(tmp_path, rated=False), "leak", folds=3, pseudo=True)
    assert result["pseudo_labels"] is True and result["rows"] == 360
    assert "cross_validation" in result


def test_the_neighbours_rise(tmp_path):
    scene = {"start": np.array([[0, 0], [1, 0], [2, 0], [9, 0], [np.nan, np.nan]], np.float32),
             "end": np.full((5, 2), np.nan, np.float32),
             "evidence": np.array([[40, 1, 6, 3], [20, 1, 6, 3], [10, 1, 6, 3], [5, 1, 6, 3], [7, 1, 6, 3]],
                                  np.float32)}
    near = baseline._near_rise(scene, 1.0)
    assert near[0] == pytest.approx(15 / 40)  # median of 20 and 10, over its own 40
    assert np.isnan(near[3]) and np.isnan(near[4])  # nobody near; not placed


def test_the_command_line(tmp_path, capsys):
    out = tmp_path / "metrics.json"
    assert baseline.main([str(write_scenes(tmp_path / "s")), "--out", str(out)]) == 0
    assert json.loads(out.read_text())["class"] == "leak"
    with pytest.raises(SystemExit):
        baseline.main([str(tmp_path / "s"), "--class", "rain"])
