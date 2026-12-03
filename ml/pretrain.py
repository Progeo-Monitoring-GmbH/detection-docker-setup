"""Self-supervised pretraining of the leak network's encoder (docs/specs/measure_events_nn.md,
"Training" 2): no ratings needed - the network learns to fill in what was hidden.

    python ml/pretrain.py ./pretrain --epochs 20 --out encoder.pt              # CPU
    python ml/pretrain.py ./pretrain --epochs 50 --device cuda --width 64 --budget 4000

The scenes come from `python manage.py export_measure_events --scenes --include-unreviewed`.
Per batch, mask():
- whole sensors (SENSOR_SHARE of those with data): their EP/WP/D, level and data-present
  channels and their evidence statics are hidden - rebuilt from the neighbours, this teaches the
  spatial structure (a funnel, an area);
- spans of SPAN_CELLS cells inside the other sensors (about SPAN_SHARE of the cells) - this
  teaches the shapes over time.
The loss: the mean squared error of the hidden cells with data (asinh-compressed signal), both
kinds reported apart, next to "zero" - the error of predicting no change from the baseline, the
yardstick the loss has to get well below. Whole locations are held out for validation; the evaluation set is never
used. The best encoder (lowest validation loss) is saved with its configuration."""

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch
from model import SceneEncoder
from scenes import SceneDataset, batches, collate

SENSOR_SHARE = 0.15
SPAN_SHARE = 0.15
SPAN_CELLS = 16  # 8 h
EVIDENCE_STATICS = slice(0, 5)  # rise / noise etc. - computed from the signal, hidden with it
HIDDEN_CHANNELS = (0, 1, 2, 3, 4)  # EP, WP, D, data present, level


def mask(batch, generator: torch.Generator):
    """(inputs, sensor_masked (N,) bool, cells_masked (N, T) bool): a copy of the batch with the
    hidden values zeroed (module docstring)."""
    nodes, valid = batch["nodes"], batch["valid"]
    count, _, cells = nodes.shape
    has_data = valid.any(dim=1)
    whole = (torch.rand(count, generator=generator) < SENSOR_SHARE) & has_data
    starts = torch.rand(count, cells // SPAN_CELLS, generator=generator) < SPAN_SHARE
    spans = starts.repeat_interleave(SPAN_CELLS, dim=1)[:, :cells]
    spans = torch.nn.functional.pad(spans, (0, cells - spans.shape[1]))
    hidden = spans | whole[:, None]
    inputs = dict(batch)
    inputs["nodes"] = nodes.clone()
    for channel in HIDDEN_CHANNELS:
        inputs["nodes"][:, channel][hidden] = 0
    inputs["statics"] = batch["statics"].clone()
    inputs["statics"][whole, EVIDENCE_STATICS] = 0
    return inputs, whole, hidden


def losses(model, batch, generator):
    """{"loss", "sensor", "span"}: the error on the hidden cells with data."""
    inputs, whole, hidden = mask(batch, generator)
    predicted = model.reconstruction(model.encode(inputs, hidden))
    error = ((predicted - batch["signal"]) ** 2).mean(dim=1)  # (N, T)
    counted = hidden & batch["valid"]
    out = {}
    for name, cells in (("loss", counted), ("sensor", counted & whole[:, None]), ("span", counted & ~whole[:, None])):
        out[name] = error[cells].mean() if cells.any() else error.sum() * 0
    # the yardstick: predicting "no change from the baseline" (0) for the hidden cells
    zero = (batch["signal"] ** 2).mean(dim=1)
    out["zero"] = zero[counted].mean() if counted.any() else zero.sum() * 0
    return out


def run_epoch(model, dataset, indices, budget, generator, optimizer=None, device="cpu"):
    sizes = [dataset.metas[i]["sensors"] for i in range(len(dataset))]
    order = indices if optimizer is None else [indices[i] for i in torch.randperm(len(indices), generator=generator)]
    totals, weights = {"loss": 0.0, "sensor": 0.0, "span": 0.0, "zero": 0.0}, 0
    model.train(optimizer is not None)
    for group in batches(sizes, budget, order):
        batch = {key: value.to(device) for key, value in collate([dataset[i] for i in group]).items()}
        with torch.set_grad_enabled(optimizer is not None):
            result = losses(model, batch, generator)
            if optimizer is not None:
                optimizer.zero_grad()
                result["loss"].backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
        size = len(group)
        for key in totals:
            totals[key] += float(result[key].detach()) * size
        weights += size
    return {key: value / max(weights, 1) for key, value in totals.items()}


def pretrain(directory, epochs=10, width=48, layers=4, heads=4, budget=2000, lr=1e-3, device="cpu", seed=0,
             out=None, log=print):
    torch.manual_seed(seed)
    generator = torch.Generator().manual_seed(seed)
    dataset = SceneDataset(directory)  # the evaluation set stays out
    if not len(dataset):
        raise SystemExit("no scenes outside the evaluation set")
    train, validation = dataset.split(seed=seed)
    model = SceneEncoder(width=width, layers=layers, heads=heads, cells=int(dataset.header["cells"])).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    history, best = [], None
    for epoch in range(1, epochs + 1):
        began = time.monotonic()
        fit = run_epoch(model, dataset, train, budget, generator, optimizer, device)
        held = run_epoch(model, dataset, validation, budget, torch.Generator().manual_seed(seed + 1), None, device) \
            if validation else {}
        entry = {"epoch": epoch, "train": fit, "validation": held, "seconds": round(time.monotonic() - began, 1)}
        history.append(entry)
        log(json.dumps(entry))
        score = held.get("loss", fit["loss"])
        if out is not None and (best is None or score < best):
            best = score
            torch.save({"state": model.state_dict(), "config": model.config, "header": dataset.header,
                        "epoch": epoch, "validation_loss": score}, out)
    return model, history


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("scenes", type=Path, help="Directory of the scene export.")
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--width", type=int, default=48)
    parser.add_argument("--layers", type=int, default=4)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--budget", type=int, default=2000, help="Sensors per batch at most.")
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--out", type=Path, default=Path("encoder.pt"), help="The best encoder is saved here.")
    args = parser.parse_args(argv)
    pretrain(args.scenes, args.epochs, args.width, args.layers, args.heads, args.budget, args.lr, args.device,
             args.seed, args.out, log=lambda text: sys.stdout.write(text + "\n"))
    return 0


if __name__ == "__main__":
    np.seterr(all="ignore")
    sys.exit(main())
