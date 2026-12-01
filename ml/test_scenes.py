"""ml/scenes.py: the scenes as the network's input and the graph of their sensors."""

import numpy as np
import pytest
import scenes
from scenes import NODE_CHANNELS, STATIC_CHANNELS, SceneDataset, batches, graph, load_scene


def edge_set(edges):
    return {(int(s), int(t)) for s, t in edges.T}


def test_the_graph_links_the_nearest_on_the_plan_both_ways():
    start = np.array([[0, 0], [10, 0], [20, 0], [100, 0]], np.float32)  # spacing 10
    edges, attr = graph(start, np.full((4, 2), np.nan, np.float32), np.full(4, -1), spacing=10.0, k=1)
    pairs = edge_set(edges)
    assert {(0, 0), (1, 1), (2, 2), (3, 3)} <= pairs  # self-loops
    assert {(1, 0), (0, 1), (2, 1), (1, 2), (2, 3), (3, 2)} <= pairs  # nearest, both ways
    assert all((t, s) in pairs for s, t in pairs)
    distance = {pair: attr[i, 0] for i, pair in enumerate(sorted(pairs))}
    assert distance[(0, 1)] == pytest.approx(1.0)  # in spacings, not pixels
    assert distance[(2, 3)] == pytest.approx(8.0)  # 80 px at a spacing of 10
    assert attr[:, 3].sum() == 4  # four self-loops


def test_far_edges_are_clipped():
    start = np.array([[0, 0], [500, 0]], np.float32)
    _, attr = graph(start, np.full((2, 2), np.nan, np.float32), np.full(2, -1), spacing=10.0, k=1)
    assert attr[:, 0].max() == scenes.MAX_DISTANCE


def test_an_unplaced_sensor_gets_its_line_and_itself_only():
    start = np.array([[0, 0], [10, 0], [np.nan, np.nan], [np.nan, np.nan]], np.float32)
    line = np.array([5, 5, 5, -1])
    edges, attr = graph(start, np.full((4, 2), np.nan, np.float32), line, spacing=10.0, k=2)
    pairs = edge_set(edges)
    assert (0, 2) in pairs and (2, 0) in pairs  # same line
    assert {pair for pair in pairs if 3 in pair} == {(3, 3)}  # neither place nor line
    same_line = {pair for i, pair in enumerate(sorted(pairs)) if attr[i, 2]}
    assert (0, 2) in same_line and (3, 3) not in same_line


def test_without_a_spacing_no_plan_edges():
    start = np.array([[0, 0], [10, 0]], np.float32)
    edges, _ = graph(start, np.full((2, 2), np.nan, np.float32), np.full(2, -1), spacing=None)
    assert edge_set(edges) == {(0, 0), (1, 1)}


def test_a_dm_band_counts_at_its_middle():
    start = np.array([[0, 0], [0, 0]], np.float32)
    end = np.array([[np.nan, np.nan], [40, 0]], np.float32)
    _, attr = graph(start, end, np.full(2, -1), spacing=10.0, k=1)
    assert attr[:, 0].max() == pytest.approx(2.0)


def test_a_scene_becomes_channels_statics_and_a_graph(export):
    dataset = SceneDataset(export, keep=lambda meta: True)
    scene = dataset[2]
    sensors = dataset.metas[2]["sensors"]
    assert scene.nodes.shape == (sensors, NODE_CHANNELS, 480) and scene.statics.shape == (sensors, STATIC_CHANNELS)
    assert np.isfinite(scene.nodes).all() and np.isfinite(scene.statics).all()
    assert (scene.signal[~scene.valid[:, None, :].repeat(3, 1)] == 0).all()  # no data: 0, never NaN
    assert (scene.nodes[:, 3] == scene.valid).all()
    assert scene.edges.max() < sensors and scene.edge_attr.shape[0] == scene.edges.shape[1]
    assert scene.product == 0  # "something else": unknown
    assert dataset[0].product == scenes.PRODUCTS.index("smartex dm")
    assert dataset[1].product == scenes.PRODUCTS.index("smartex mx")
    assert load_scene(export, {**dataset.metas[1], "product": "something else"}, dataset.header).product == 0


def test_the_time_channels_follow_the_onset(export):
    scene = SceneDataset(export, keep=lambda meta: True)[0]
    onset = 144  # cell of 13:30 (13:47 floored)
    hour = np.arctan2(scene.nodes[0, 20, onset], scene.nodes[0, 21, onset]) % (2 * np.pi) / (2 * np.pi) * 24
    assert hour == pytest.approx(13.5, abs=0.01)


def test_the_evaluation_set_stays_out_and_locations_are_split_whole(export):
    dataset = SceneDataset(export)
    assert len(dataset) == 11 and not any(meta["evaluation"] for meta in dataset.metas)
    train, validation = dataset.split(share=0.3)
    assert train and validation
    held = {dataset.metas[i]["location_id"] for i in validation}
    assert not held & {dataset.metas[i]["location_id"] for i in train}


def test_batches_keep_to_the_sensor_budget():
    groups = batches([6, 9, 14, 20, 30], budget=25, order=[0, 1, 2, 3, 4])
    assert groups == [[0, 1], [2], [3], [4]]
    assert sorted(i for group in groups for i in group) == [0, 1, 2, 3, 4]
