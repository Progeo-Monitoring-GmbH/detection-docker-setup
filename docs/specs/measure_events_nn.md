# Neural measure-event classifier (design)

Status (2026-12-01): phases 0 and 1 built - the prompt after the login, the training queue, the
evaluation set, the scene export and the baseline. Built ahead: the network's encoder and its masked
pretraining ([ml/](../../ml/README.md)). No ratings yet, no trained classifier. Tells leaks apart
from disturbances (step, box,
spike, overlay, none, corrupt data) on the measurement series of a device. It learns from the
ratings staff give under `/staff/measure-events/`.

## Requirements

1. **Any number of sensors.** A device has 1 to about 600 pairs (5725: 591, 5961: 408). One
   model has to serve all of them without padding to a maximum.
2. **Product-aware.** smartex mx, mx-PEEL, mx-va, mx-al, dm (bands, not points), is, vt, M5 AIN4
   and geologger differ in geometry, pulldown (100 kΩ … 100 Ω) and noise.
3. **Spatial.** A leak forms a potential funnel around its place. Rain, an overlay or the supply
   lift a whole area, and a sensor fault stays on one sensor or one measuring line. Telling
   these apart is the core of the task ([funnel.py](../../progeo/helper/measure_events/funnel.py),
   [link.py](../../progeo/helper/measure_events/link.py) do it by rule today).
4. **All relevant parameters.** EP/WP over time, the daily cycle, the noise floor, the corrupt
   data flags, the climate, rain, and the rule features.

## Where it sits: a second stage

The rules detector ([pipeline.py](../../progeo/helper/measure_events/pipeline.py)) stays the
candidate generator. The network judges its candidates and also manual regions.

- Labels exist only for events reviewers were shown, which are rule candidates and manual
  regions. A network trained on them can judge candidates; it has never seen anything else.
- The rules are cheap and their recall can be tuned (lower thresholds give more candidates).
  The network then raises precision.
- A later stage can scan windows without candidates (see Phase 4). Until then manual regions
  are the way to report leaks the rules missed.

## Labels from the staff reviews

A review is one reviewer's rating of **one sensor** of an event: a level per class out of
0 / 25 / 50 / 75 / 100. The UI shows 0 as **"Ausgeschlossen"** and 100 as **"Definitiv"**
([ProgeoMeasureEventReview](../../progeo/v1/models/measure_events.py)). The training target per
(event, sensor, class):

| level | target | weight | why |
|---|---|---|---|
| Definitiv (100) | 1.0 | 1.0 | a confirmed case, the most valuable label |
| 75 | 0.75 | 0.5 | |
| 50 | 0.5 | 0.1 | "unsure": hardly informative |
| 25 | 0.25 | 0.5 | |
| Ausgeschlossen (0) | 0.0 | 1.0 | excluded: on a rule "leak" candidate, a hard negative |
| not rated | – | 0 | **unknown, not negative**: reviewers rate only the classes they see |

- Several reviewers: weighted mean of their targets. Their spread lowers the weight. Once
  reviewers overlap enough, a per-reviewer reliability (Dawid-Skene) replaces the plain mean.
- Sensors of the event nobody rated carry no loss, but they stay in the input as context.
- Event level: derived from the sensor head (noisy-OR over the members), not labelled separately.
- Classes are multi-label sigmoids. Leak and overlay may be rated high on one sensor at once.
  `predicted` for the UI stays the strongest class.
- Splits are **by location** (group k-fold). A location never appears on both sides, because
  neighbouring events of one roof are nearly duplicates. On top of that, the newest months are
  held out as a time split.
- A fixed **evaluation set**: events drawn at random (not by the queue below), each rated by
  two reviewers. That set measures the model and the agreement between reviewers. It is never
  trained on.

## One sample: a scene

One event window on one device with **all** its sensors, not only the event's members. The
neighbours outside the event are what tells a funnel from an area. The window is the export's
`[onset - 3 d, onset + 7 d)`, 480 cells of 30 min
([window.py](../../progeo/helper/measure_events/window.py)).

Per sensor and cell (node × time, C_t ≈ 14 channels):
- EP, WP, D and D without the daily cycle, each minus the sensor's baseline over its noise
  (`grid.noise_scale`).
- log(1 + D / noise floor): the absolute level, needed for saturation and the noise floor.
- The daily swing taken out (`Grid.daily_amp` / noise).
- Validity mask, long gap before the cell.
- The six corrupt-data flags (`quality.KINDS`).

Shared by all sensors per cell (C_g ≈ 10), broadcast to every node:
- Outdoor temperature, relative humidity, dew point, the device's own dew point, with masks.
- Rain start, hours since rain.
- Time of day and day of year as sin/cos.

Per sensor, static:
- log noise, log noise floor.
- Role: founder, recruit or outside the event.
- Own onset offset.
- The rule features per sensor (`features._sensors_features`: height/noise, rise time, retain,
  return, decay, fall), robust-scaled and clipped, with "missing" masks.
- Placed or not; for a dm band its length in sensor spacings.

Per device/event (global):
- **Product** as an embedding (the models above + "unknown"). Older smartboxes and the legacy
  controllers have no `hardware` (78 % of the events in the local copy): the product then comes
  from the location's project type (`scenes.product_of`, its source is exported); "Unknown" and
  "Versuchsprojekte" stay unknown (23 % of the events, 90 projects - setting their project type
  improves the data).
- log pulldown, log sensor count, data interval.
- The event-level rule features (funnel_*, diurnal_strength, dew_corr, daily_recurrence,
  corrupt_*, gap_share, lines_n) with masks.

Geometry as edges, never as absolute coordinates (plans have no common orientation or scale):
- k nearest neighbours (k = 12) on the plan, plus all sensors of the same measuring line (MPLE).
- Edge features: distance in sensor spacings (the median nearest-neighbour distance, as
  funnel.py), same line, distance along the line, and for dm bands segment-to-segment distance
  and overlap.
- An unplaced sensor gets only its line edges and the "unplaced" flag.

## Architecture

A permutation-equivariant graph network over the sensors with shared weights per node. The
number of sensors only changes the size of the graph, not the weights.

```
nodes (S × 480 × (C_t + C_g))
  │  Linear → 64
  │  temporal stem: 2 × strided Conv1d (480 → 120 tokens of 2 h), residual, GroupNorm
  │  FiLM: γ, β = MLP(product embedding, pulldown, sensor statics)   ← product-aware
  ▼
4 × space-time block on S × 120 tokens
  │  temporal: dilated depthwise-separable Conv1d per sensor (receptive field ≈ the window)
  │  spatial:  graph attention over the k-NN + line neighbours, per time token,
  │            edge features as attention bias                          ← funnel vs. area
  │  residual + LayerNorm each
  ▼
node readout: attention pooling over time (query anchored at the onset token) → z_i (128)
  ├─ sensor head: MLP → 7 class logits per sensor            (trained on the per-sensor ratings)
  └─ event head: attention pooling over nodes (members favoured) + global token
                 (event rule features, product) → 7 class logits
aux (pretraining only): masked-cell decoder, masked-sensor decoder from its neighbours
```

- Size about 0.5 M parameters, small on purpose because labels are few.
- Cost per layer is about S · 120 · (k · 64 + 64²). That is ~0.35 GFLOP for 600 sensors, so CPU
  inference per event takes milliseconds.
- **Why not full attention over all sensors:** O(S²) at 600 sensors, and no locality prior. A
  funnel is local.
- **Why not a CNN on a rasterised plan:** positions are irregular, dm bands are segments, and
  plans differ in scale. Graphs take them as they are.
- **Why not one sensor at a time** (today's export): it cannot see a funnel or an area, which is
  the difference that matters most.

## Training

1. **Gradient boosting baseline first** on the event and per-sensor rule features (LightGBM).
   It takes a day and shows how much signal the features carry. The network has to beat it on
   the evaluation set, otherwise it is not worth running.
2. **Self-supervised pretraining** on unlabelled scenes. Locally there are 54,113 detected
   events (0 rated), in production more, plus random windows. The tasks are masked cells and
   masked sensors reconstructed from their neighbours, which teaches the spatial structure
   without labels.
3. **Rule distillation** with a low weight: the rule scores as soft targets, a starting point.
   The weight goes to zero as ratings grow, so the network does not inherit the rules' mistakes.
4. **Supervised** on the ratings: masked loss with the weights above, class weights against the
   imbalance (locally 24,330 box vs 828 overlay candidates).
5. **Calibration**: temperature scaling on held-out locations, so "leak 0.8" means 80 %.

Augmentation:
- Random sensor dropout and subsets (robust to the sensor count, unplaced sensors).
- Shifts of a few cells, amplitude scaling within physical bounds, extra gaps and noise.
- Mirrored/rotated plans (the edges are invariant anyway).
- Synthetic leaks for pretraining only, built from
  [measure_events_synth.py](../../progeo/tests/measure_events_synth.py).

Metrics, always on held-out locations:
- Per-class PR-AUC.
- Leak recall at a fixed precision.
- Confusion of leak with overlay, step and box.
- IoU of the affected sensors.
- All of it per product as well.

## The review page as the label factory

- **The prompt after the login** ([RatePromptModal.tsx](../../frontend/src/main/staff/RatePromptModal.tsx)):
  after a staff login (at most once a day per user and browser) a modal asks to rate 1 to 3
  rule "leak" events. "Jetzt bewerten" loads the
  rating of `/staff/measure-events/` into the modal, one event after the other ("Später" closes
  it). The events come from `GET /v1/measure-events/prompt/`
  ([measure_events_viewset.py](../../progeo/v1/viewsets/measure_events_viewset.py) `_prompt_rows`).
- **Training queue** (`_prompt_rows`): first one event of the evaluation set that still lacks
  its two reviewers, then the events with the fewest reviewers and the most uncertain rule score
  (the leak score nearest 0.5), random within. Once a model exists, its entropy and its
  disagreement with the rules replace the rule score.
- **Evaluation set** ([training.py](../../progeo/helper/measure_events/training.py)): md5 of
  "<project>:<event>" below "1a" (10.2 % of the events), the same in Python and in SQL, marked in
  both exports.
- The model's prediction appears only after the reviewer has saved their own rating, as the
  other reviewers' ratings do today. Otherwise it anchors the reviewer.
- Numpad: rating with the numeric keypad works with Num Lock on and off (event.code).
- The rating guideline for reviewers: [measure_events_rating_guide.md](measure_events_rating_guide.md).
- **Progress** at the top of the page ([training_stats.py](../../progeo/helper/measure_events/training_stats.py),
  `GET /v1/measure-events/training/`): rated leak sensors against 300, "Definitiv" against 50,
  evaluation events rated twice against 100, the share of reviewer pairs at most one level apart.

## Data and code

- **Scene export** (built): [scenes.py](../../progeo/helper/measure_events/scenes.py),
  `python manage.py export_measure_events --scenes`. What follows was the plan; the module
  docstring lists the arrays as built.
  - Per event: node arrays S × C × T (float16, compressed), node statics, positions/lines
    (edges are built when loading), global context, the ratings per sensor and reviewer, and
    split keys (project, location, device, month).
  - Versioned with DETECTOR_VERSION and a hash of the data.
  - A 600-sensor scene is about 4.6 MB uncompressed.
- **Training code** in its own [ml/](../../ml/README.md) package, outside the Django app and
  outside the production requirements. The baseline ([ml/baseline.py](../../ml/baseline.py))
  needs scikit-learn only; PyTorch comes with the network.
- **Inference**: the trained model as ONNX, run in the scan right after `detect()`. The scan has
  the grids and flags of the window at hand anyway. Results go to `event.scores["nn"]` with a
  `model_version`. Staff see them next to the rule scores, after their own rating.

## Phases

| phase | content | done when |
|---|---|---|
| 0 | rating guideline, words for 0/100, numpad, prompt after the login, training queue, fixed evaluation set (built) | evaluation set rated twice |
| 1 | scene export, gradient boosting baseline (built) | baseline numbers per class and product - needs ratings |
| 2 | network v1: temporal stem + graph attention on pooled sensor embeddings, supervised + distillation | beats the baseline on held-out locations |
| 3 | pretraining, full space-time blocks, affected sensors / leak place | localisation measured |
| (built ahead) | scene loader and graph, encoder with space-time blocks, masked pretraining ([ml/](../../ml/README.md)) - first run: 128 scenes, CPU; on unseen locations the hidden cells come out 23 % better than "no change" | |
| 4 | ONNX in the scan, monitoring, retraining on new ratings; window scan without candidates | in production as a second opinion |

## Risks

- **Too few labels.** The network needs some thousands of rated sensors. Before that the
  gradient boosting baseline is the better model.
- **Selection bias.** Reviewers see rule candidates only, so missed leaks are rare in the data.
  Manual regions and random windows counter it.
- **Rare products** (few dm or vt devices): the product embedding can overfit. Regularise it,
  evaluate per product.
- **Missing or uncalibrated positions.** The model must work without them (line edges, the
  "unplaced" flag); it is evaluated on devices without a plan as well.
- **Drift.** Firmware, pulldown changes and re-provisioning change the data. Retrain and
  monitor per product.
