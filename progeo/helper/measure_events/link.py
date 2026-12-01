"""Which sensors of an event belong together (rules-7) - their place, not only their time.

The edges rising within group_cells of each other form one group (candidates.group_edges) -
on a large device two leaks far apart, or a leak and a disturbance elsewhere, at the same
hour would be one event. Two sensors are linked when

- they lie on the same measuring line (MPLE, the point named "<MPLE>-<POS>" by the
  Auto-Repair): electrically connected, a change on the line shows on all of its sensors;
- or they lie near each other on the plan: within link_spacings sensor spacings (the median
  nearest-neighbour distance of the device's placed sensors - the positions are plan
  coordinates, the spacing makes it unit-free) - a potential funnel spreads to the neighbours.

An edge group splits into its linked parts (connected components: a chain of neighbours is
one part). A group covering at least link_whole_share of the device's placed sensors stays
whole - the whole area rising (rain, an overlay, the supply) is one event, not many. Founders
without position or line cannot be judged: they stay with the largest part. Recruits (sensors
rising only moderately at the same time, candidates.recruit_members) join an event only when
linked to it (through its members, step by step); those without position or line join as before.
Without positions and lines (no plan) nothing changes."""

from dataclasses import dataclass

import numpy as np

from .candidates import Group
from .funnel import _spacing


@dataclass
class Linkage:
    placed: np.ndarray  # S bool: a position or a line known
    adjacent: np.ndarray  # S x S bool: linked (same line, or within link_spacings)
    lines: np.ndarray  # S, the MPLE line (-1: unknown)

    @classmethod
    def of(cls, positions, lines, params: dict, sensors: int) -> "Linkage | None":
        """The links of a device's `sensors` pairs - None when no sensor has a position or a line."""
        xy = np.full((sensors, 2), np.nan)
        if positions is not None:
            known = np.asarray(positions, dtype=np.float64)[:sensors]
            xy[:len(known)] = known
        line = np.full(sensors, -1, dtype=np.int64)
        if lines is not None:
            known = np.asarray(lines, dtype=np.int64)[:sensors]
            line[:len(known)] = known
        has_xy = np.isfinite(xy).all(axis=1)
        placed = has_xy | (line >= 0)
        if not placed.any():
            return None
        adjacent = (line[:, None] >= 0) & (line[:, None] == line[None, :])
        spacing = _spacing(xy[has_xy])
        if spacing > 0:
            reach = float(params["link_spacings"]) * spacing
            with np.errstate(invalid="ignore"):
                distance = np.hypot(xy[:, None, 0] - xy[None, :, 0], xy[:, None, 1] - xy[None, :, 1])
                adjacent |= distance <= reach  # NaN (no position) compares False
        return cls(placed, adjacent, line)

    def _component(self, start: int, allowed: set[int]) -> list[int]:
        seen, todo = {start}, [start]
        while todo:
            s = todo.pop()
            for t in np.flatnonzero(self.adjacent[s]):
                t = int(t)
                if t in allowed and t not in seen:
                    seen.add(t)
                    todo.append(t)
        return sorted(seen)

    def parts(self, sensors: list[int]) -> list[list[int]]:
        """The linked parts (connected components) of the placed `sensors`, largest first."""
        left = {s for s in sensors if self.placed[s]}
        parts = []
        while left:
            part = self._component(min(left), left)
            parts.append(part)
            left -= set(part)
        return sorted(parts, key=lambda part: (-len(part), part[0]))

    def split(self, group: Group, params: dict) -> list[Group]:
        """The group's linked parts as groups of their own (onset: their earliest member) - the
        group itself when it is one part, or covers link_whole_share of the placed sensors."""
        parts = self.parts(group.sensors)
        placed = sum(len(part) for part in parts)
        if len(parts) < 2 or placed >= float(params["link_whole_share"]) * int(self.placed.sum()):
            return [group]
        parts[0] = parts[0] + [s for s in group.sensors if not self.placed[s]]
        cells = dict(zip(group.sensors, group.cells, strict=True))
        out = []
        for part in parts:
            members = sorted(part)
            out.append(Group(min(cells[s] for s in members), members, group.kind, [cells[s] for s in members]))
        return sorted(out, key=lambda part: (part.onset, part.sensors))

    def joining(self, members: list[int], candidates: list[int]) -> list[int]:
        """Of `candidates`, those linked to `members` - directly or through candidates linked
        already; candidates without position and line join too (they cannot be judged)."""
        placed_members = [s for s in members if self.placed[s]]
        if not placed_members:
            return sorted(candidates)
        allowed = set(placed_members) | {s for s in candidates if self.placed[s]}
        reached = set()
        for s in placed_members:
            if s not in reached:
                reached |= set(self._component(s, allowed))
        return sorted(s for s in candidates if not self.placed[s] or s in reached)

    def lines_of(self, sensors: list[int]) -> float:
        """How many measuring lines the sensors lie on - NaN when none of them has a line."""
        lines = {int(self.lines[s]) for s in sensors if self.lines[s] >= 0}
        return float(len(lines)) if lines else float("nan")
