"""Grid-based A* pathfinding respecting layered walkability, bridges, and tile-edge fences."""

import heapq
import math
from collections import deque
from typing import Dict, List, Optional, Set, Tuple

from .world_map import (
    ACTIVE_BOUNDS,
    TILE_SIZE,
    LayeredWorld,
    tile_center_px,
)

TileCoord = Tuple[int, int]


def find_nearest_walkable(
    world: LayeredWorld,
    target_tx: int,
    target_ty: int,
    bounds: Optional[Dict[str, int]] = None,
) -> Optional[TileCoord]:
    """Return target tile if walkable, otherwise BFS for nearest walkable tile."""
    b = bounds or ACTIVE_BOUNDS
    clamped_tx = max(b["min_tx"], min(b["max_tx"], target_tx))
    clamped_ty = max(b["min_ty"], min(b["max_ty"], target_ty))

    def in_bounds(tx: int, ty: int) -> bool:
        return b["min_tx"] <= tx <= b["max_tx"] and b["min_ty"] <= ty <= b["max_ty"]

    if in_bounds(clamped_tx, clamped_ty) and world.is_walkable_tile(clamped_tx, clamped_ty):
        return (clamped_tx, clamped_ty)

    visited: Set[TileCoord] = {(clamped_tx, clamped_ty)}
    queue: deque[TileCoord] = deque([(clamped_tx, clamped_ty)])
    directions = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)]

    while queue:
        cx, cy = queue.popleft()
        for dx, dy in directions:
            nx, ny = cx + dx, cy + dy
            if (nx, ny) in visited or not in_bounds(nx, ny):
                continue
            visited.add((nx, ny))
            if world.is_walkable_tile(nx, ny):
                return (nx, ny)
            queue.append((nx, ny))
    return None


def find_nearest_adjacent_walkable(
    world: LayeredWorld,
    start_tile: TileCoord,
    target_tx: int,
    target_ty: int,
) -> Optional[TileCoord]:
    """Find best walkable tile adjacent (4-way or diagonal) to an object tile."""
    if world.is_walkable_tile(target_tx, target_ty):
        return (target_tx, target_ty)

    candidates: List[Tuple[float, TileCoord]] = []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            nx, ny = target_tx + dx, target_ty + dy
            if not world.is_walkable_tile(nx, ny):
                continue
            if not world.can_cross_edge(nx, ny, target_tx, target_ty):
                continue
            dist = math.hypot(nx - start_tile[0], ny - start_tile[1]) + 0.05 * (abs(dx) + abs(dy))
            candidates.append((dist, (nx, ny)))

    if not candidates:
        return find_nearest_walkable(world, target_tx, target_ty)

    candidates.sort(key=lambda item: item[0])
    for _, cand in candidates:
        if cand == start_tile or find_path(world, start_tile, cand):
            return cand
    return candidates[0][1]


def _has_clear_line_of_sight(world: LayeredWorld, a: TileCoord, b: TileCoord) -> bool:
    """Ensure straight line between two tiles stays clear of obstacles and edge fences."""
    # If either endpoint has edge objects nearby, keep grid waypoints exact
    if abs(a[0] - b[0]) > 1 or abs(a[1] - b[1]) > 1:
        min_x, max_x = min(a[0], b[0]), max(a[0], b[0])
        min_y, max_y = min(a[1], b[1]), max(a[1], b[1])
        for qy in range(min_y, max_y + 1):
            for qx in range(min_x, max_x + 1):
                if world.get_objects_at(qx, qy, layer="edge"):
                    return False

    ax, ay = tile_center_px(a[0], a[1])
    bx, by = tile_center_px(b[0], b[1])
    dist = math.hypot(bx - ax, by - ay)
    if dist == 0:
        return True
    steps = max(2, int(math.ceil(dist / (TILE_SIZE * 0.25))))
    margin = 4.5
    for i in range(steps + 1):
        t = i / steps
        px = ax + (bx - ax) * t
        py = ay + (by - ay) * t
        for ox, oy in ((-margin, -margin), (margin, -margin), (-margin, margin), (margin, margin)):
            tx = math.floor((px + ox) / TILE_SIZE)
            ty = math.floor((py + oy) / TILE_SIZE)
            if not world.is_walkable_tile(tx, ty):
                return False
    return True


def _smooth_tile_path(world: LayeredWorld, tiles: List[TileCoord]) -> List[TileCoord]:
    if len(tiles) <= 2:
        return tiles
    smoothed: List[TileCoord] = [tiles[0]]
    anchor = 0
    while anchor < len(tiles) - 1:
        furthest = anchor + 1
        for probe in range(len(tiles) - 1, anchor + 1, -1):
            if _has_clear_line_of_sight(world, tiles[anchor], tiles[probe]):
                furthest = probe
                break
        smoothed.append(tiles[furthest])
        anchor = furthest
    return smoothed


def find_path(
    world: LayeredWorld,
    start_tile: TileCoord,
    goal_tile: TileCoord,
    bounds: Optional[Dict[str, int]] = None,
) -> List[Tuple[float, float]]:
    """Compute A* path on tile grid and return world-pixel waypoints (excluding start)."""
    if start_tile == goal_tile:
        return []
    if not world.is_walkable_tile(goal_tile[0], goal_tile[1]):
        return []

    def allowed(tx: int, ty: int) -> bool:
        if not world.is_walkable_tile(tx, ty):
            return False
        if bounds is not None:
            return (
                bounds["min_tx"] <= tx <= bounds["max_tx"]
                and bounds["min_ty"] <= ty <= bounds["max_ty"]
            )
        return True

    open_heap: List[Tuple[float, int, TileCoord]] = []
    counter = 0
    heapq.heappush(open_heap, (0.0, counter, start_tile))
    came_from: Dict[TileCoord, TileCoord] = {}
    g_score: Dict[TileCoord, float] = {start_tile: 0.0}
    closed: Set[TileCoord] = set()

    neighbors = [
        (1, 0, 1.0),
        (-1, 0, 1.0),
        (0, 1, 1.0),
        (0, -1, 1.0),
        (1, 1, math.sqrt(2)),
        (-1, 1, math.sqrt(2)),
        (1, -1, math.sqrt(2)),
        (-1, -1, math.sqrt(2)),
    ]

    while open_heap:
        _, _, current = heapq.heappop(open_heap)
        if current in closed:
            continue
        if current == goal_tile:
            raw_tiles: List[TileCoord] = []
            node = current
            while node in came_from:
                raw_tiles.append(node)
                node = came_from[node]
            raw_tiles.append(start_tile)
            raw_tiles.reverse()
            smoothed = _smooth_tile_path(world, raw_tiles)
            return [tile_center_px(tx, ty) for tx, ty in smoothed[1:]]

        closed.add(current)
        cx, cy = current

        for dx, dy, cost in neighbors:
            nx, ny = cx + dx, cy + dy
            if not allowed(nx, ny):
                continue
            if dx != 0 and dy != 0:
                if not allowed(cx + dx, cy) or not allowed(cx, cy + dy):
                    continue
            if not world.can_cross_edge(cx, cy, nx, ny):
                continue
            tentative_g = g_score[current] + cost
            if tentative_g < g_score.get((nx, ny), float("inf")):
                came_from[(nx, ny)] = current
                g_score[(nx, ny)] = tentative_g
                h = math.hypot(goal_tile[0] - nx, goal_tile[1] - ny)
                counter += 1
                heapq.heappush(open_heap, (tentative_g + h, counter, (nx, ny)))

    return []
