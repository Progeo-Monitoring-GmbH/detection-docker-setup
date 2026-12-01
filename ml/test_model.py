"""ml/model.py and ml/pretrain.py: shapes for any number of sensors, the same answer for the
sensors in any order, nothing hidden leaks into the input, the pretraining learns."""

import numpy as np
import pytest
import torch

pytest.importorskip("torch")

from model import SceneEncoder
from pretrain import HIDDEN_CHANNELS, mask, pretrain
from scenes import SceneDataset, collate


def small():
    torch.manual_seed(0)
    return SceneEncoder(width=16, layers=2, heads=2).eval()


def test_any_number_of_sensors_in_one_batch(export):
    dataset = SceneDataset(export, keep=lambda meta: True)
    batch = collate([dataset[0], dataset[1], dataset[3]])  # 6, 9 and 20 sensors
    model = small()
    tokens = model.encode(batch)
    assert tokens.shape == (35, 60, 16)
    assert model.reconstruction(tokens).shape == (35, 3, 480)
    assert batch["edges"].max() < 35 and int(batch["scene"].max()) == 2


def permuted(batch, order):
    """The batch with its sensors in `order` (one scene)."""
    inverse = torch.empty_like(order)
    inverse[order] = torch.arange(len(order))
    out = dict(batch)
    for key in ("nodes", "signal", "valid", "statics", "target", "weight", "scene"):
        out[key] = batch[key][order]
    out["edges"] = inverse[batch["edges"]]
    return out


def test_the_sensors_order_does_not_matter(export):
    batch = collate([SceneDataset(export, keep=lambda meta: True)[3]])
    order = torch.from_numpy(np.random.default_rng(1).permutation(20))
    model = small()
    with torch.no_grad():
        plain = model.encode(batch)
        shuffled = model.encode(permuted(batch, order))
    assert torch.allclose(plain[order], shuffled, atol=1e-5)


def test_nothing_hidden_reaches_the_input(export):
    batch = collate([SceneDataset(export, keep=lambda meta: True)[2]])
    inputs, whole, hidden = mask(batch, torch.Generator().manual_seed(3))
    assert whole.any() and hidden.any()
    for channel in HIDDEN_CHANNELS:
        assert (inputs["nodes"][:, channel][hidden] == 0).all()
    assert (inputs["statics"][whole, :5] == 0).all()
    # other values at the hidden cells: the same prediction
    other = dict(batch)
    other["nodes"] = batch["nodes"].clone()
    other["nodes"][:, :3][hidden[:, None, :].expand(-1, 3, -1)] = 1e3
    other["statics"] = batch["statics"].clone()
    other["statics"][whole, :5] = 7.0
    again, _, _ = mask(other, torch.Generator().manual_seed(3))
    model = small()
    with torch.no_grad():
        assert torch.equal(model.encode(inputs, hidden), model.encode(again, hidden))
    assert torch.equal(batch["nodes"][:, 0], collate([SceneDataset(export, keep=lambda m: True)[2]])["nodes"][:, 0])


def test_the_pretraining_learns_and_saves_the_best_encoder(export, tmp_path):
    out = tmp_path / "encoder.pt"
    _model, history = pretrain(export, epochs=6, width=16, layers=2, heads=2, budget=40, lr=3e-3, out=out,
                              log=lambda text: None)
    assert history[-1]["train"]["loss"] < history[0]["train"]["loss"]
    assert history[0]["validation"] and history[0]["train"]["sensor"] > 0
    saved = torch.load(out, weights_only=False)
    restored = SceneEncoder(**saved["config"])
    restored.load_state_dict(saved["state"])
    assert saved["validation_loss"] == min(entry["validation"]["loss"] for entry in history)
