# ml – training of the leak model

The training side of [docs/specs/measure_events_nn.md](../docs/specs/measure_events_nn.md). It runs outside
the backend in its own environment: nothing here is imported by Django, and its requirements are
not the backend's.

```sh
python -m venv ml/.venv
ml/.venv/bin/pip install -r ml/requirements.txt      # Windows: ml\.venv\Scripts\pip

# the data: scenes with the staff ratings (run in the backend's environment)
python manage.py export_measure_events --scenes --out ./scenes

# phase 1: the baseline the network has to beat
ml/.venv/bin/python ml/baseline.py ./scenes                  # leak
ml/.venv/bin/python ml/baseline.py ./scenes --class box --out box.json
ml/.venv/bin/python -m pytest ml                             # its tests
```

## The network: pretraining (no ratings needed)

```sh
ml/.venv/bin/pip install -r ml/requirements-nn.txt          # adds PyTorch (see the file for CPU/GPU)
python manage.py export_measure_events --scenes --include-unreviewed --out ./pretrain   # backend env
ml/.venv/bin/python ml/pretrain.py ./pretrain --epochs 20 --out encoder.pt
ml/.venv/bin/python ml/pretrain.py ./pretrain --epochs 50 --device cuda --width 64 --budget 4000
```

- [scenes.py](scenes.py): a scene as the network's input - channels per sensor and cell, the
  sensor's statics, the device, and the graph of its sensors (nearest on the plan in sensor
  spacings, nearest on the same measuring line, a self-loop each).
- [model.py](model.py): the encoder - temporal stem, FiLM on product / device / sensor, space-time
  blocks with graph attention over the edges. One set of weights for any number of sensors.
- [pretrain.py](pretrain.py): hides whole sensors (rebuilt from their neighbours) and spans of
  cells, learns to fill them in. Whole locations are held out for validation; the evaluation set
  is never used. Saves the best encoder with its configuration.
- Memory grows with sensors x edges x tokens: `--budget` (sensors per batch) bounds it. Not yet
  measured on a GPU - start with the defaults and raise `--budget` / `--width` while it fits.

- **The evaluation set** (`evaluation` in scenes.jsonl, about 10 % of the events, fixed by a
  hash) is never trained on. The baseline reports it separately.
- **Without ratings** (the start), `--pseudo-labels` uses the rules' predicted class as labels.
  That only shows the pipeline runs; the numbers mean nothing.
- Splits are by location: the sensors of one roof never end up on both sides.
