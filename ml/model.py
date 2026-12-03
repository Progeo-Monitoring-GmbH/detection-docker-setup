"""The leak network's encoder (docs/specs/measure_events_nn.md, "Architecture") and the head of its
self-supervised pretraining - plain PyTorch, the graph attention without PyTorch Geometric.

    nodes (N sensors of all scenes x NODE_CHANNELS + 1 "masked" x T cells)
      -> Linear to `width` per cell
      -> temporal stem: `downsample` strided Conv1d (T -> T / 2**downsample tokens)
      -> FiLM from the product, the device and the sensor's statics      (product-aware)
      -> `layers` space-time blocks: a dilated depthwise Conv1d over the tokens per sensor,
         then graph attention over the sensor's edges per token          (funnel vs. area)
      -> tokens (N, T', width)
    reconstruction head: tokens -> the 3 signal channels of every cell (pretraining)

Weights are shared by all sensors: the number of sensors only changes the graph. The fine-tuning
heads (class per sensor, per event) come with the supervised phase."""

import math

import torch
from scenes import EDGE_CHANNELS, GLOBAL_CHANNELS, NODE_CHANNELS, PRODUCTS, STATIC_CHANNELS
from torch import nn

INPUT_CHANNELS = NODE_CHANNELS + 1  # + "masked" (the pretraining's)


class GraphAttention(nn.Module):
    """Multi-head attention of every node over its incoming edges, per time token: softmax over
    the edges ending in a node (scatter max for stability), edge features as a bias per head."""

    def __init__(self, width: int, heads: int):
        super().__init__()
        assert width % heads == 0
        self.heads, self.head = heads, width // heads
        self.query, self.key, self.value = (nn.Linear(width, width) for _ in range(3))
        self.edge_bias = nn.Sequential(nn.Linear(EDGE_CHANNELS, 16), nn.GELU(), nn.Linear(16, heads))
        self.out = nn.Linear(width, width)

    def forward(self, h, edges, edge_attr):
        nodes, tokens, _ = h.shape
        source, target = edges
        q = self.query(h).view(nodes, tokens, self.heads, self.head)[target]
        k = self.key(h).view(nodes, tokens, self.heads, self.head)[source]
        v = self.value(h).view(nodes, tokens, self.heads, self.head)[source]
        logits = (q * k).sum(-1) / math.sqrt(self.head) + self.edge_bias(edge_attr)[:, None, :]  # (E, T', H)
        index = target[:, None, None].expand_as(logits)
        peak = torch.full((nodes, tokens, self.heads), -torch.inf, dtype=logits.dtype, device=logits.device)
        peak = peak.scatter_reduce(0, index, logits, reduce="amax", include_self=True)
        weights = torch.exp(logits - peak[target])
        total = torch.zeros_like(peak).index_add_(0, target, weights)
        alpha = weights / total[target].clamp_min(1e-12)
        mixed = torch.zeros(nodes, tokens, self.heads, self.head, dtype=h.dtype, device=h.device)
        mixed.index_add_(0, target, alpha[..., None] * v)
        return self.out(mixed.reshape(nodes, tokens, -1))


class SpaceTimeBlock(nn.Module):
    def __init__(self, width: int, heads: int, dilation: int):
        super().__init__()
        self.temporal = nn.Conv1d(width, width, kernel_size=5, padding=2 * dilation, dilation=dilation, groups=width)
        self.mix = nn.Linear(width, width)
        self.norm_time = nn.LayerNorm(width)
        self.spatial = GraphAttention(width, heads)
        self.norm_space = nn.LayerNorm(width)

    def forward(self, h, edges, edge_attr):
        time = self.temporal(h.transpose(1, 2)).transpose(1, 2)
        h = self.norm_time(h + self.mix(nn.functional.gelu(time)))
        return self.norm_space(h + self.spatial(h, edges, edge_attr))


class SceneEncoder(nn.Module):
    def __init__(self, width: int = 48, layers: int = 4, heads: int = 4, downsample: int = 3, cells: int = 480):
        super().__init__()
        assert cells % (2 ** downsample) == 0
        self.config = {"width": width, "layers": layers, "heads": heads, "downsample": downsample, "cells": cells}
        self.factor = 2 ** downsample
        self.input = nn.Linear(INPUT_CHANNELS, width)
        self.stem = nn.ModuleList(nn.Conv1d(width, width, kernel_size=4, stride=2, padding=1)
                                  for _ in range(downsample))
        self.product = nn.Embedding(len(PRODUCTS), 8)
        self.film = nn.Sequential(nn.Linear(8 + GLOBAL_CHANNELS + STATIC_CHANNELS, 64), nn.GELU(),
                                  nn.Linear(64, 2 * width))
        self.blocks = nn.ModuleList(SpaceTimeBlock(width, heads, dilation=2 ** (layer % 3)) for layer in range(layers))
        self.reconstruct = nn.Linear(width, 3 * self.factor)

    def encode(self, batch, masked=None):
        """Tokens (N, T', width). masked (N, T) bool: cells whose signal is hidden - the caller
        has zeroed them in batch["nodes"]; here only the "masked" channel is added."""
        nodes = batch["nodes"]
        flag = (masked if masked is not None else torch.zeros(nodes.shape[0], nodes.shape[2], dtype=torch.bool,
                                                              device=nodes.device))
        x = torch.cat([nodes, flag[:, None, :].to(nodes.dtype)], dim=1)  # (N, C, T)
        h = self.input(x.transpose(1, 2)).transpose(1, 2)  # (N, width, T)
        for conv in self.stem:
            h = nn.functional.gelu(conv(h))
        h = h.transpose(1, 2)  # (N, T', width)
        scene = batch["scene"]
        condition = torch.cat([self.product(batch["product"])[scene], batch["globals"][scene], batch["statics"]], 1)
        gamma, beta = self.film(condition).chunk(2, dim=1)
        h = h * (1 + gamma[:, None, :]) + beta[:, None, :]
        for block in self.blocks:
            h = block(h, batch["edges"], batch["edge_attr"])
        return h

    def reconstruction(self, tokens):
        """The 3 signal channels of every cell (N, 3, T) from the tokens."""
        nodes, count, _ = tokens.shape
        cells = self.reconstruct(tokens).view(nodes, count, 3, self.factor)
        return cells.permute(0, 2, 1, 3).reshape(nodes, 3, count * self.factor)
