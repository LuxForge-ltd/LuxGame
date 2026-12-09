"""Authoritative server-side world simulation, timed robot instruction queue, and animal AI."""

import logging
import math
import random
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from . import inventory as inv
from .inventory import ITEM_CATALOG, ROBOT_SLOTS, Inventory
from .pathfinding import find_nearest_adjacent_walkable, find_nearest_walkable, find_path
from .world_map import (
    ACTIVE_BOUNDS,
    ANIMAL_DEFINITIONS,
    BUILD_CATALOG,
    CHUNK_SIZE,
    GROUND_HARVEST_METADATA,
    HOSTED_ITEM_CATALOG,
    INFRASTRUCTURE_LAYERS,
    OBJECT_METADATA,
    PLANT_CATALOG,
    PLAYER_SPAWN_TILE,
    PROCESS_RECIPES,
    STARTING_HEIGHT,
    STARTING_WIDTH,
    TILE_SIZE,
    LayeredWorld,
    WorldObject,
    px_to_tile,
    tile_center_px,
)
from .storage import (
    CONTAINER_COLORS,
    COLOR_IDS,
    INTERACTION_RANGE_TILES,
    STARTER_CONTAINERS,
    GroundPile,
    StorageContainer,
    clean_name,
)

_log = logging.getLogger(__name__)

ROBOT_SPEED_PX = 64.0
TICK_HZ = 20.0
TICK_DT = 1.0 / TICK_HZ

QUICK_GATHER_STEP_SEC = 5.0
QUICK_GATHER_MAX_SEC = 60.0
MAX_INSTRUCTION_DURATION_SEC = 24 * 3600.0
MAX_QUEUE_CAPACITY_SEC = 24 * 3600.0
OUTCOME_TTL_SEC = 2.8
MAX_HISTORY_ENTRIES = 100

BUILD_LOOKUP = {item["kind"]: item for item in BUILD_CATALOG + PLANT_CATALOG + HOSTED_ITEM_CATALOG}
RECIPE_LOOKUP = {item["recipe"]: item for item in PROCESS_RECIPES}

MATERIAL_HISTORY_META: Dict[str, Tuple[str, str, str, str]] = {
    # material -> (action_verb, icon_kind, singular, plural)
    "logs": ("Gathered", "axe", "log", "logs"),
    "stone": ("Extracted", "pickaxe", "stone", "stone"),
    "berries": ("Gathered", "basket", "berry", "berries"),
    "fibers": ("Cut", "scythe", "fiber", "fibers"),
    "planks": ("Crafted", "workbench", "plank", "planks"),
    "cut_stone": ("Crafted", "workbench", "cut stone", "cut stone"),
    "berry_press": ("Crafted", "workbench", "berry jam", "berry jam"),
}


def _format_duration_words(seconds: float) -> str:
    secs = max(0.0, float(seconds))
    if secs < 1.0:
        if secs <= 0.05:
            return "0 seconds"
        return f"{secs:.1f} seconds"
    whole = round(secs)
    if whole < 120:
        return "1 second" if whole == 1 else f"{whole} seconds"
    mins, rem_s = divmod(whole, 60)
    hours, rem_m = divmod(mins, 60)
    parts: List[str] = []
    if hours > 0:
        parts.append(f"{hours} hour" if hours == 1 else f"{hours} hours")
    if rem_m > 0:
        parts.append(f"{rem_m} minute" if rem_m == 1 else f"{rem_m} minutes")
    if rem_s > 0 and hours == 0:
        parts.append(f"{rem_s} second" if rem_s == 1 else f"{rem_s} seconds")
    return " ".join(parts)



def _direction_from_delta(dx: float, dy: float, fallback: str) -> str:
    if abs(dx) < 1e-3 and abs(dy) < 1e-3:
        return fallback
    if abs(dx) >= abs(dy):
        return "right" if dx > 0 else "left"
    return "down" if dy > 0 else "up"


@dataclass
class TaskItem:
    id: str
    type: str  # move | gather | process | construct | remove | place | relocate
    label: str
    tx: int
    ty: int
    duration: float = 0.0
    elapsed: float = 0.0
    work_elapsed: float = 0.0
    phase: str = "approach"  # approach | work | pickup | carry_walk | drop
    status: str = "queued"  # queued | travelling | working | completed | blocked | cancelled
    payload: Dict[str, Any] = field(default_factory=dict)
    yielded_units: int = 0
    blocked_reason: Optional[str] = None

    def progress(self) -> float:
        if self.duration <= 0:
            return 1.0 if self.status == "completed" else 0.0
        return max(0.0, min(1.0, self.elapsed / self.duration))

    def remaining_duration(self) -> float:
        if self.duration <= 0:
            return 0.0
        return max(0.0, self.duration - self.elapsed)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "label": self.label,
            "tx": self.tx,
            "ty": self.ty,
            "status": self.status,
            "phase": self.phase,
            "duration": round(self.duration, 2),
            "assignedDuration": round(self.duration, 2),
            "elapsed": round(self.elapsed, 2),
            "remainingDuration": round(self.remaining_duration(), 2),
            "progress": round(self.progress(), 3),
            "payload": self.payload,
            "targetResource": self.payload.get("resourceKind"),
            "objectId": self.payload.get("objectId"),
            "yieldedUnits": self.yielded_units,
            "blockedReason": self.blocked_reason,
        }


@dataclass
class MovingEntity:
    id: str
    kind: str  # "robot" or animal species
    name: str
    x: float
    y: float
    speed_px: float
    direction: str = "down"
    state: str = "idle"
    waypoints: List[Tuple[float, float]] = field(default_factory=list)
    home_zone: Optional[Dict[str, int]] = None
    idle_timer: float = 0.0
    target_x: Optional[float] = None
    target_y: Optional[float] = None

    def step_movement(self, world: LayeredWorld, dt: float) -> None:
        if not self.waypoints:
            if self.state == "walk":
                self.state = "idle"
            self.target_x = None
            self.target_y = None
            return

        remaining_dist = self.speed_px * dt
        while self.waypoints and remaining_dist > 1e-4:
            wx, wy = self.waypoints[0]
            dx = wx - self.x
            dy = wy - self.y
            dist = math.hypot(dx, dy)
            if dist <= remaining_dist:
                self.x = wx
                self.y = wy
                self.direction = _direction_from_delta(dx, dy, self.direction)
                remaining_dist -= dist
                self.waypoints.pop(0)
            else:
                nx = self.x + (dx / dist) * remaining_dist
                ny = self.y + (dy / dist) * remaining_dist
                ntx, nty = px_to_tile(nx, ny)
                if world.is_walkable_tile(ntx, nty):
                    self.x = max(TILE_SIZE * 0.5, min(STARTING_WIDTH * TILE_SIZE - TILE_SIZE * 0.5, nx))
                    self.y = max(TILE_SIZE * 0.5, min(STARTING_HEIGHT * TILE_SIZE - TILE_SIZE * 0.5, ny))
                    self.direction = _direction_from_delta(dx, dy, self.direction)
                else:
                    self.waypoints.clear()
                remaining_dist = 0.0

        self.state = "walk" if self.waypoints else "idle"
        if not self.waypoints:
            self.target_x = None
            self.target_y = None

    def to_snapshot(self) -> Dict[str, Any]:
        vx = 0.0
        vy = 0.0
        if self.state == "walk" and self.waypoints:
            wx, wy = self.waypoints[0]
            dx = wx - self.x
            dy = wy - self.y
            dist = math.hypot(dx, dy)
            if dist > 1e-4:
                vx = (dx / dist) * self.speed_px
                vy = (dy / dist) * self.speed_px

        return {
            "id": self.id,
            "kind": self.kind,
            "name": self.name,
            "x": round(self.x, 2),
            "y": round(self.y, 2),
            "vx": round(vx, 2),
            "vy": round(vy, 2),
            "direction": self.direction,
            "state": self.state,
            "targetX": round(self.target_x, 2) if self.target_x is not None else None,
            "targetY": round(self.target_y, 2) if self.target_y is not None else None,
            "waypoints": [[round(wx, 1), round(wy, 1)] for wx, wy in self.waypoints[:12]],
        }


class WorldSimulation:
    def __init__(self) -> None:
        self.tick_count = 0
        self.sim_time = 0.0
        self.world = LayeredWorld()
        self.world_dirty = False
        self._next_task_num = 1
        self._next_history_num = 1

        px, py = tile_center_px(*PLAYER_SPAWN_TILE)
        self.robot = MovingEntity(
            id="player",
            kind="robot",
            name="LuxBot",
            x=px,
            y=py,
            speed_px=ROBOT_SPEED_PX,
            direction="down",
            state="idle",
        )

        # Physical stock: the robot's own 27 slots, storage boxes and piles on the ground.
        # The global `materials` total is derived from these and never stored.
        self.robot_inventory = Inventory(id="robot", kind="robot", capacity=ROBOT_SLOTS)
        for item, qty in (("logs", 4), ("stone", 4), ("berries", 3), ("planks", 4), ("cut_stone", 2)):
            inv.insert(self.robot_inventory, item, qty)
        self.containers: Dict[str, StorageContainer] = {}
        starter_by_tile = {(c[0], c[1]): c for c in STARTER_CONTAINERS}
        for obj in self.world.objects.values():
            if obj.kind == "storage_box":
                _tx, _ty, name, color, capacity = starter_by_tile.get((obj.tx, obj.ty), (0, 0, "Storage Box", "natural", 18))
                self.containers[obj.id] = StorageContainer(
                    object_id=obj.id,
                    name=name,
                    color=color,
                    inventory=Inventory(id=obj.id, kind="storage", capacity=capacity),
                )
        self.piles: Dict[str, GroundPile] = {}
        self._next_pile_num = 1

        self.active_task: Optional[TaskItem] = None
        self.pending_tasks: List[TaskItem] = []
        self.manual_move_target: Optional[Tuple[int, int]] = None
        self.last_quick_gather_task_id: Optional[str] = None
        self.recent_outcomes: List[Dict[str, Any]] = []
        self.activity_history: List[Dict[str, Any]] = []

        self.carrying_object: Optional[WorldObject] = None
        self.carrying_origin: Optional[Tuple[int, int]] = None
        self.work_target: Optional[Dict[str, Any]] = None

        self.animals: List[MovingEntity] = []
        for idx, cfg in enumerate(ANIMAL_DEFINITIONS):
            ax, ay = tile_center_px(*cfg["spawn_tile"])
            self.animals.append(
                MovingEntity(
                    id=cfg["id"],
                    kind=cfg["species"],
                    name=cfg["name"],
                    x=ax,
                    y=ay,
                    speed_px=cfg["speed_px"],
                    direction="down",
                    state="idle",
                    home_zone=cfg["home_zone"],
                    idle_timer=1.0 + idx * 0.8,
                )
            )

        # Statistics observer (backend.stats). It is only told what happened and can never
        # change or stop gameplay: every call goes through _emit, which swallows its errors.
        self.observer: Any = None
        self._end_context: Optional[str] = None

    def _emit(self, event: str, *args: Any) -> None:
        observer = self.observer
        if observer is None:
            return
        try:
            getattr(observer, event)(self, *args)
        except Exception:  # noqa: BLE001 - statistics must never interrupt the simulation
            try:
                observer.failed(event)
            except Exception:  # noqa: BLE001
                _log.debug("statistics observer failed on %s", event)

    def _next_task_id(self) -> str:
        tid = f"task_{self._next_task_num}"
        self._next_task_num += 1
        return tid

    @property
    def materials(self) -> Dict[str, int]:
        """Read-only global total of owned items: robot, storage boxes and ground piles."""
        sources: List[Inventory] = [self.robot_inventory]
        sources.extend(c.inventory for c in self.containers.values())
        sources.extend(p.inventory for p in self.piles.values())
        return inv.aggregate(sources)

    def _has_materials(self, cost: Dict[str, int]) -> bool:
        """Building and crafting draw only on what the robot carries (locks respected)."""
        return inv.has_available(self.robot_inventory, cost)

    def _consume_materials(self, cost: Dict[str, int]) -> bool:
        """All-or-nothing: every input is checked before any unit is used."""
        if inv.consume(self.robot_inventory, cost):
            self.world_dirty = True
            self._emit("items_consumed", cost)
            return True
        return False

    def _give_to_robot(self, item: str, qty: int) -> int:
        """Put produced items in the robot's inventory; any excess drops at its feet. Returns dropped."""
        added = inv.insert(self.robot_inventory, item, qty)
        if added:
            self._emit("items_manufactured", item, added, "robot", "robot")
        left = qty - added
        if left > 0:
            left -= self._spill_to_ground(item, left, self._robot_tile())
        self.world_dirty = True
        return qty - added

    def get_used_capacity_seconds(self) -> float:
        total = 0.0
        if self.active_task is not None:
            total += self.active_task.remaining_duration()
        for task in self.pending_tasks:
            total += task.remaining_duration()
        return total

    def get_remaining_capacity_seconds(self) -> float:
        return max(0.0, MAX_QUEUE_CAPACITY_SEC - self.get_used_capacity_seconds())

    def get_queue_capacity_snapshot(self) -> Dict[str, Any]:
        used = self.get_used_capacity_seconds()
        rem = max(0.0, MAX_QUEUE_CAPACITY_SEC - used)
        return {
            "maxSeconds": MAX_QUEUE_CAPACITY_SEC,
            "usedSeconds": round(used, 2),
            "remainingSeconds": round(rem, 2),
        }

    def has_assigned_work(self) -> bool:
        return self.active_task is not None or len(self.pending_tasks) > 0

    def _record_outcome(self, task: TaskItem, status: str, reason: Optional[str] = None) -> None:
        self._emit("task_outcome", task, status, reason)
        task.status = status
        if reason:
            task.blocked_reason = reason
        # Movement arrivals should silently clear markers without showing "Done"
        if task.type == "move" and status == "completed":
            return
        self.recent_outcomes.append(
            {
                "id": task.id,
                "type": task.type,
                "label": task.label,
                "tx": task.tx,
                "ty": task.ty,
                "status": status,
                "resourceKind": task.payload.get("resourceKind"),
                "reason": reason,
                "expiresAt": self.sim_time + OUTCOME_TTL_SEC,
            }
        )
        if len(self.recent_outcomes) > 8:
            self.recent_outcomes = self.recent_outcomes[-8:]

    def _prune_outcomes(self) -> None:
        if self.recent_outcomes:
            self.recent_outcomes = [o for o in self.recent_outcomes if o["expiresAt"] > self.sim_time]

    def _next_history_id(self) -> str:
        hid = f"hist_{self._next_history_num}"
        self._next_history_num += 1
        return hid

    def _record_activity_history(
        self,
        task: TaskItem,
        action: str,
        icon_kind: str,
        resource: str,
        resource_label: str,
        quantity: int,
        status: str = "completed",
        summary: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Record one reverse-chronological summary entry for a productive task."""
        work_sec = round(max(0.0, task.work_elapsed), 1)
        duration_text = _format_duration_words(work_sec)
        if summary is None:
            if task.type in {"construct", "place", "relocate", "remove"} and quantity == 1:
                summary = f"{action} {resource_label} in {duration_text}."
            else:
                summary = f"{action} {quantity} {resource_label} in {duration_text}."
        entry: Dict[str, Any] = {
            "id": self._next_history_id(),
            "taskId": task.id,
            "taskType": task.type,
            "action": action,
            "iconKind": icon_kind,
            "resource": resource,
            "resourceLabel": resource_label,
            "quantity": int(quantity),
            "workingDurationSeconds": work_sec,
            "completedAt": int(round(time.time() * 1000)),
            "status": status,
            "summary": summary,
        }
        self.activity_history.insert(0, entry)
        self._emit("history_entry", task, entry)
        if len(self.activity_history) > MAX_HISTORY_ENTRIES:
            del self.activity_history[MAX_HISTORY_ENTRIES:]
        self.world_dirty = True
        return entry

    def _record_gather_history(self, task: TaskItem, status: str, note: Optional[str] = None) -> None:
        mat_name = str(task.payload.get("material") or task.payload.get("resourceKind") or "resource")
        qty = int(task.yielded_units)
        meta = MATERIAL_HISTORY_META.get(mat_name)
        if meta is not None:
            action, icon_kind, singular, plural = meta
            label = singular if qty == 1 else plural
        else:
            action = "Gathered"
            icon_kind = "interact"
            label = mat_name.replace("_", " ")
        summary = None
        if note:
            summary = f"{action} {qty} {label} in {_format_duration_words(task.work_elapsed)}. {note}"
        self._record_activity_history(
            task=task,
            action=action,
            icon_kind=icon_kind,
            resource=mat_name,
            resource_label=label,
            quantity=qty,
            status=status,
            summary=summary,
        )

    def _finish_gather_inventory_full(self, task: TaskItem) -> None:
        """End a gather cleanly when nothing more fits: keep what was gathered, move on."""
        task.duration = round(task.elapsed, 2)
        if task.yielded_units > 0:
            self._record_gather_history(task, status="completed", note="Inventory full.")
        self._record_outcome(task, "blocked", "Inventory full")
        if self.last_quick_gather_task_id == task.id:
            self.last_quick_gather_task_id = None
        self.work_target = None
        self.active_task = None
        self.robot.state = "idle"
        self._advance_queue()

    def clear_history(self) -> None:
        if self.activity_history:
            self.activity_history.clear()
            self.world_dirty = True

    def get_activity_history_snapshot(self) -> List[Dict[str, Any]]:
        return [dict(item) for item in self.activity_history]

    def _resolve_gather_target(
        self, tx: int, ty: int, object_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        if not self.world.in_active_bounds(tx, ty):
            return None

        obj: Optional[WorldObject] = None
        if object_id:
            obj = self.world.objects.get(object_id)
        if obj is None:
            for candidate in self.world.get_objects_at(tx, ty):
                meta = OBJECT_METADATA.get(candidate.kind, {})
                if "yield" in meta:
                    obj = candidate
                    break

        if obj is not None:
            meta = OBJECT_METADATA.get(obj.kind, {})
            if "yield" in meta:
                mat_name, _qty = meta["yield"]
                interval = float(meta.get("yield_interval", 1.25))
                return {
                    "targetKey": f"obj:{obj.id}",
                    "objectId": obj.id,
                    "resourceKind": obj.kind,
                    "label": obj.label,
                    "tx": obj.tx,
                    "ty": obj.ty,
                    "material": mat_name,
                    "interval": interval,
                    "allowAdjacent": True,
                }

        # Check harvestable ground tile (e.g. tall_grass) if no solid blocking object occupies it
        ground = self.world.get_ground(tx, ty)
        gmeta = GROUND_HARVEST_METADATA.get(ground)
        if gmeta is not None and self.world.is_walkable_tile(tx, ty):
            mat_name, _qty = gmeta["yield"]
            return {
                "targetKey": f"ground:{tx},{ty}",
                "objectId": None,
                "resourceKind": ground,
                "label": gmeta["label"],
                "tx": tx,
                "ty": ty,
                "material": mat_name,
                "interval": float(gmeta.get("yield_interval", 1.25)),
                "allowAdjacent": False,
            }

        return None

    def _compute_duration(self, task_type: str, payload: Dict[str, Any]) -> float:
        if task_type == "move":
            return 0.0
        if task_type == "gather":
            req = payload.get("duration")
            if isinstance(req, (int, float)) and req > 0:
                return float(max(1.0, min(MAX_INSTRUCTION_DURATION_SEC, float(req))))
            return QUICK_GATHER_STEP_SEC
        if task_type == "remove":
            return 1.0
        if task_type == "relocate":
            return 0.65
        if task_type == "process":
            recipe = RECIPE_LOOKUP.get(payload.get("recipe", ""))
            if recipe:
                qty = sum(recipe["input"].values())
                return round(0.75 + 0.22 * qty * recipe["complexity"], 2)
            return 1.3
        if task_type in {"construct", "place"}:
            entry = BUILD_LOOKUP.get(payload.get("kind", ""))
            if entry:
                qty = max(1, sum(entry.get("cost", {}).values()))
                return round(0.65 + 0.25 * qty * entry.get("complexity", 1.0), 2)
            return 1.1
        return 1.0

    def validate_task_enqueue(
        self,
        task_type: str,
        tx: int,
        ty: int,
        data: Dict[str, Any],
    ) -> Optional[str]:
        if task_type not in {"gather", "process", "construct", "remove", "place", "relocate"}:
            return "Manual movement cannot be queued" if task_type == "move" else "Unsupported task type"
        if not self.world.in_active_bounds(tx, ty):
            return "Outside world bounds"

        if task_type == "gather":
            target = self._resolve_gather_target(tx, ty, str(data.get("objectId") or ""))
            if target is None:
                return "No harvestable resource here"
            if self.get_remaining_capacity_seconds() <= 0.01:
                return "24h queue limit reached"

        elif task_type == "construct":
            kind = str(data.get("kind", ""))
            entry = BUILD_LOOKUP.get(kind)
            if not entry:
                return "Unknown structure"
            if not self._has_materials(entry.get("cost", {})):
                return "Insufficient materials"
            edge_side = data.get("edgeSide")
            if not self.world.can_place_object(kind, entry["layer"], tx, ty, edge_side=edge_side):
                return "Invalid placement tile"

        elif task_type == "place":
            kind = str(data.get("kind", ""))
            entry = BUILD_LOOKUP.get(kind)
            if not entry:
                return "Unknown item"
            if not self._has_materials(entry.get("cost", {})):
                return "Insufficient materials"
            hosts = self.world.get_objects_at(tx, ty, layer="item_host")
            if not hosts:
                return "Requires a host surface"
            if len(self.world.get_hosted_items(hosts[0].id)) >= 2:
                return "Surface is full"

        elif task_type == "process":
            recipe = RECIPE_LOOKUP.get(str(data.get("recipe", "")))
            if not recipe:
                return "Unknown recipe"
            if not self._has_materials(recipe["input"]):
                return "Insufficient materials"

        elif task_type == "relocate":
            obj_id = str(data.get("objectId", ""))
            obj = self.world.objects.get(obj_id)
            if obj is None:
                return "Object no longer exists"
            dtx = int(data.get("destTx", tx))
            dty = int(data.get("destTy", ty))
            if not self.world.can_place_object(
                obj.kind,
                obj.layer,
                dtx,
                dty,
                obj.footprint_w,
                obj.footprint_h,
                obj.edge_side,
                ignore_object_id=obj.id,
            ):
                return "Destination blocked"

        if task_type != "move" and task_type != "gather":
            dur = self._compute_duration(task_type, data)
            if self.get_remaining_capacity_seconds() + 1e-4 < dur:
                return "24h queue limit reached"

        return None

    def enqueue_quick_gather(
        self,
        tx: int,
        ty: int,
        object_id: Optional[str] = None,
    ) -> Tuple[Optional[TaskItem], Optional[str], bool]:
        """
        Quick left-click resource instruction:
        - First click creates a 5s gather instruction.
        - Consecutive clicks on the same resource extend that instruction by +5s up to 60s.
        - Switching resources or returning after another instruction creates a new instruction.
        Returns: (task, notice_or_error_reason, was_capped)
        """
        target = self._resolve_gather_target(tx, ty, object_id)
        if target is None:
            return None, "No harvestable resource here", False

        target_key = target["targetKey"]
        rem_cap = self.get_remaining_capacity_seconds()

        # Check if the most recent quick-gather instruction is still active or queued on this same resource
        if self.last_quick_gather_task_id is not None:
            existing = self._find_task(self.last_quick_gather_task_id)
            if (
                existing is not None
                and existing.type == "gather"
                and existing.payload.get("targetKey") == target_key
            ):
                quick_headroom = QUICK_GATHER_MAX_SEC - existing.duration
                if quick_headroom <= 0.01:
                    return existing, "Quick assign limit (60s) reached", True
                if rem_cap <= 0.01:
                    return existing, "24h queue limit reached", True

                delta = min(QUICK_GATHER_STEP_SEC, quick_headroom, rem_cap)
                existing.duration = round(existing.duration + delta, 2)
                capped_by_queue = rem_cap < QUICK_GATHER_STEP_SEC and rem_cap <= quick_headroom
                if capped_by_queue:
                    return existing, "Queue capped at 24h limit", True
                if delta < QUICK_GATHER_STEP_SEC:
                    return existing, "Quick assign limit (60s) reached", True
                return existing, None, False

        if rem_cap <= 0.01:
            return None, "24h queue limit reached", True

        dur = round(min(QUICK_GATHER_STEP_SEC, rem_cap), 2)
        payload = {
            "targetKey": target_key,
            "objectId": target["objectId"],
            "resourceKind": target["resourceKind"],
            "material": target["material"],
            "interval": target["interval"],
            "allowAdjacent": target["allowAdjacent"],
            "duration": dur,
        }
        task = self._create_and_queue_task("gather", target["tx"], target["ty"], payload, dur)
        if task is None:
            return None, "Resource unreachable", False

        self.last_quick_gather_task_id = task.id
        if dur < QUICK_GATHER_STEP_SEC:
            return task, "Queue capped at 24h limit", True
        return task, None, False

    def enqueue_task_with_notice(
        self,
        task_type: str,
        tx: int,
        ty: int,
        payload: Optional[Dict[str, Any]] = None,
    ) -> Tuple[Optional[TaskItem], Optional[str], bool]:
        """Enqueue a general task (advanced menu, build, move, etc.) enforcing 24h cap."""
        data = dict(payload or {})
        self.last_quick_gather_task_id = None

        err = self.validate_task_enqueue(task_type, tx, ty, data)
        if err is not None:
            return None, err, False

        if task_type == "move":
            task = self.enqueue_task("move", tx, ty, data)
            if task is None:
                return None, "Could not route to target", False
            return task, None, False

        if task_type == "gather":
            target = self._resolve_gather_target(tx, ty, str(data.get("objectId") or ""))
            if target is None:
                return None, "No harvestable resource here", False
            rem_cap = self.get_remaining_capacity_seconds()
            if rem_cap <= 0.01:
                return None, "24h queue limit reached", True
            req_dur = self._compute_duration("gather", data)
            actual_dur = round(min(req_dur, MAX_INSTRUCTION_DURATION_SEC, rem_cap), 2)
            capped = actual_dur + 0.01 < req_dur
            merged_payload = {
                "targetKey": target["targetKey"],
                "objectId": target["objectId"],
                "resourceKind": target["resourceKind"],
                "material": target["material"],
                "interval": target["interval"],
                "allowAdjacent": target["allowAdjacent"],
                "duration": actual_dur,
            }
            task = self._create_and_queue_task("gather", target["tx"], target["ty"], merged_payload, actual_dur)
            if task is None:
                return None, "Resource unreachable", False
            notice = "Capped at remaining 24h queue capacity" if capped else None
            return task, notice, capped

        task = self.enqueue_task(task_type, tx, ty, data)
        if task is None:
            return None, "Could not route to target", False
        return task, None, False

    def _create_and_queue_task(
        self,
        task_type: str,
        tx: int,
        ty: int,
        data: Dict[str, Any],
        duration: float,
    ) -> Optional[TaskItem]:
        label = self._build_task_label(task_type, tx, ty, data)
        task = TaskItem(
            id=self._next_task_id(),
            type=task_type,
            label=label,
            tx=tx,
            ty=ty,
            duration=duration,
            elapsed=0.0,
            phase="approach",
            status="queued",
            payload=data,
        )
        if self.active_task is None:
            if not self._activate_task(task):
                return None
        else:
            # Verify target is at least reachable in principle before queuing
            if not self._can_reach_target(tx, ty, allow_adjacent=bool(data.get("allowAdjacent", task_type != "move"))):
                self._record_outcome(task, "blocked", "No clear path to target")
                return None
            self.pending_tasks.append(task)
        self._emit("task_issued", task)
        return task

    def _can_reach_target(self, target_tx: int, target_ty: int, allow_adjacent: bool) -> bool:
        start_tile = px_to_tile(self.robot.x, self.robot.y)
        if not self.world.is_walkable_tile(*start_tile):
            nearest = find_nearest_walkable(self.world, *start_tile)
            if nearest is None:
                return False
            start_tile = nearest
        if allow_adjacent:
            goal_tile = find_nearest_adjacent_walkable(self.world, start_tile, target_tx, target_ty)
        else:
            goal_tile = find_nearest_walkable(self.world, target_tx, target_ty)
        if goal_tile is None:
            return False
        if start_tile == goal_tile:
            return True
        return bool(find_path(self.world, start_tile, goal_tile))

    def enqueue_task(
        self,
        task_type: str,
        tx: int,
        ty: int,
        payload: Optional[Dict[str, Any]] = None,
    ) -> Optional[TaskItem]:
        data = dict(payload or {})
        self.last_quick_gather_task_id = None
        if self.validate_task_enqueue(task_type, tx, ty, data) is not None:
            return None

        if task_type == "move":
            goal = find_nearest_walkable(self.world, tx, ty)
            if goal is None:
                return None
            tx, ty = goal
            if self.pending_tasks:
                tail = self.pending_tasks[-1]
                if tail.type == "move" and tail.tx == tx and tail.ty == ty:
                    return tail
            elif self.active_task and self.active_task.type == "move" and self.active_task.tx == tx and self.active_task.ty == ty:
                return self.active_task

        if task_type == "gather" and "targetKey" not in data:
            target = self._resolve_gather_target(tx, ty, str(data.get("objectId") or ""))
            if target is None:
                return None
            tx, ty = target["tx"], target["ty"]
            data["targetKey"] = target["targetKey"]
            data["objectId"] = target["objectId"]
            data["resourceKind"] = target["resourceKind"]
            data["material"] = target["material"]
            data["interval"] = target["interval"]
            data["allowAdjacent"] = target["allowAdjacent"]

        duration = self._compute_duration(task_type, data)
        if task_type != "move":
            rem_cap = self.get_remaining_capacity_seconds()
            if rem_cap <= 0.01:
                return None
            duration = round(min(duration, MAX_INSTRUCTION_DURATION_SEC, rem_cap), 2)

        return self._create_and_queue_task(task_type, tx, ty, data, duration)

    def start_manual_move(self, tx: int, ty: int) -> Optional[Tuple[int, int]]:
        """
        Immediate non-queued manual movement.
        Available ONLY when task queue is empty and no task is active.
        Clicking another destination while manually moving replaces the previous destination.
        """
        if self.has_assigned_work():
            return None
        if not self.world.in_active_bounds(tx, ty):
            return None
        goal = find_nearest_walkable(self.world, tx, ty)
        if goal is None:
            return None
        gx, gy = goal
        if not self._route_robot_to(gx, gy, allow_adjacent=False):
            return None
        self.manual_move_target = (gx, gy) if self.robot.waypoints else None
        return (gx, gy)

    def enqueue_direct_move(self, tx: int, ty: int) -> Optional[TaskItem]:
        """Legacy helper: manual movement is non-queued and only runs when idle."""
        self.start_manual_move(tx, ty)
        return None

    def interrupt_and_move(self, tx: int, ty: int) -> Optional[TaskItem]:
        """Forced movement is disabled while the robot has assigned work."""
        if self.has_assigned_work():
            return None
        self.start_manual_move(tx, ty)
        return None

    def _find_task(self, task_id: str) -> Optional[TaskItem]:
        if self.active_task is not None and self.active_task.id == task_id:
            return self.active_task
        for t in self.pending_tasks:
            if t.id == task_id:
                return t
        return None

    def _complete_active_task_from_duration(self, task: TaskItem) -> None:
        """Complete or remove an active task when its remaining working duration is reduced to zero."""
        if task.type == "gather":
            if task.status == "working":
                self._award_continuous_gather_yield(task)
            if task.yielded_units > 0 or task.work_elapsed > 0.0:
                task.duration = round(task.elapsed, 2)
                if task.yielded_units > 0:
                    self._record_gather_history(task, status="completed")
                self._record_outcome(task, "completed")
            else:
                self._record_outcome(task, "cancelled")
        else:
            if task.status == "working" and task.work_elapsed > 0.0:
                task.duration = round(task.elapsed, 2)
                if task.type == "relocate" and task.phase == "pickup":
                    self._cancel_active_task_cleanly()
                    self._advance_queue()
                    return
                if task.type != "relocate":
                    self._complete_work_task(task)
                self._record_outcome(task, "completed")
            else:
                self._record_outcome(task, "cancelled")

        if self.last_quick_gather_task_id == task.id:
            self.last_quick_gather_task_id = None
        self.work_target = None
        self.active_task = None
        self.robot.state = "idle"
        self._advance_queue()

    def adjust_task_duration(
        self,
        task_id: str,
        delta_seconds: Optional[float] = None,
        set_remaining_seconds: Optional[float] = None,
    ) -> Tuple[bool, Optional[str], bool]:
        """Adjust working duration of an active or pending task, enforcing 24h queue cap and completing/removing at 0s."""
        task = self._find_task(task_id)
        if task is None:
            return False, "Instruction not found", False

        rem_cap = self.get_remaining_capacity_seconds()
        current_rem = task.remaining_duration()

        if set_remaining_seconds is not None:
            desired_rem = max(0.0, min(MAX_INSTRUCTION_DURATION_SEC - task.elapsed, float(set_remaining_seconds)))
            delta = desired_rem - current_rem
        elif delta_seconds is not None:
            delta = float(delta_seconds)
        else:
            return False, None, False

        if delta > 0:
            if rem_cap <= 0.01:
                return False, "24h queue limit reached", True
            max_task_add = MAX_INSTRUCTION_DURATION_SEC - task.duration
            actual_add = min(delta, rem_cap, max_task_add)
            if actual_add <= 0.01:
                return False, "Maximum 24h instruction duration reached", True
            task.duration = round(task.duration + actual_add, 2)
            if task is self.active_task and self.work_target is not None:
                self.work_target["remaining"] = round(task.remaining_duration(), 1)
                self.work_target["progress"] = round(task.progress(), 3)
            capped = actual_add + 0.01 < delta
            notice = "Capped at remaining 24h queue capacity" if capped and rem_cap <= max_task_add else None
            return True, notice, capped

        if delta < 0:
            new_rem = current_rem + delta
            if new_rem <= 0.01:
                if task is self.active_task:
                    self._complete_active_task_from_duration(task)
                else:
                    self.pending_tasks = [t for t in self.pending_tasks if t.id != task.id]
                    if self.last_quick_gather_task_id == task.id:
                        self.last_quick_gather_task_id = None
                return True, None, False

            task.duration = round(task.elapsed + new_rem, 2)
            if task is self.active_task and self.work_target is not None:
                self.work_target["remaining"] = round(task.remaining_duration(), 1)
                self.work_target["progress"] = round(task.progress(), 3)
            return True, None, False

        return False, None, False

    def call_animal(self, animal_id: str) -> bool:
        """Gently call an animal toward a walkable tile in its home zone near LuxBot."""
        animal = next((a for a in self.animals if a.id == animal_id), None)
        if animal is None or animal.home_zone is None:
            return False
        zone = animal.home_zone
        rtx, rty = px_to_tile(self.robot.x, self.robot.y)
        atx, aty = px_to_tile(animal.x, animal.y)

        best: Optional[Tuple[float, Tuple[int, int]]] = None
        for ty in range(zone["min_ty"], zone["max_ty"] + 1):
            for tx in range(zone["min_tx"], zone["max_tx"] + 1):
                if not self.world.is_walkable_tile(tx, ty):
                    continue
                d = math.hypot(tx - rtx, ty - rty)
                if best is None or d < best[0]:
                    best = (d, (tx, ty))
        if best is None:
            return False
        dest_tile = best[1]
        if dest_tile == (atx, aty):
            animal.direction = _direction_from_delta(self.robot.x - animal.x, self.robot.y - animal.y, animal.direction)
            return True
        waypoints = find_path(self.world, (atx, aty), dest_tile, bounds=zone)
        if not waypoints:
            return False
        animal.waypoints = waypoints
        animal.target_x = waypoints[-1][0]
        animal.target_y = waypoints[-1][1]
        animal.state = "walk"
        return True

    def _build_task_label(self, task_type: str, tx: int, ty: int, data: Dict[str, Any]) -> str:
        if task_type == "move":
            return f"Move ({tx}, {ty})"
        if task_type == "gather":
            rkind = data.get("resourceKind", "")
            if not rkind:
                obj = self.world.objects.get(data.get("objectId", ""))
                rkind = obj.kind if obj else ""
            if rkind == "tree":
                return "Harvest logs"
            if rkind == "rock":
                return "Extract stone"
            if rkind in {"berry_bush", "sun_crop"}:
                return "Harvest berries"
            if rkind == "tall_grass":
                return "Cut tall grass"
            return "Gather"
        if task_type == "process":
            recipe = RECIPE_LOOKUP.get(data.get("recipe", ""))
            return recipe["label"] if recipe else "Process materials"
        if task_type == "construct":
            entry = BUILD_LOOKUP.get(data.get("kind", ""))
            return f"Build {entry['label']}" if entry else "Construct"
        if task_type == "place":
            entry = BUILD_LOOKUP.get(data.get("kind", ""))
            return f"Place {entry['label']}" if entry else "Place item"
        if task_type == "remove":
            obj = self.world.objects.get(data.get("objectId", ""))
            return f"Remove {obj.label}" if obj else "Remove object"
        if task_type == "relocate":
            obj = self.world.objects.get(data.get("objectId", ""))
            dtx, dty = data.get("destTx", tx), data.get("destTy", ty)
            name = obj.label if obj else "object"
            return f"Relocate {name} -> ({dtx}, {dty})"
        return task_type.title()

    def _activate_task(self, task: TaskItem) -> bool:
        self.manual_move_target = None
        self.active_task = task
        self.work_target = None
        task.phase = "approach"
        task.elapsed = 0.0
        task.status = "travelling"
        allow_adj = bool(task.payload.get("allowAdjacent", task.type != "move"))
        if not self._route_robot_to(task.tx, task.ty, allow_adjacent=allow_adj):
            self._record_outcome(task, "blocked", "No clear path to target")
            self.active_task = None
            return False
        return True

    def _route_robot_to(self, target_tx: int, target_ty: int, allow_adjacent: bool) -> bool:
        start_tile = px_to_tile(self.robot.x, self.robot.y)
        if not self.world.is_walkable_tile(*start_tile):
            nearest = find_nearest_walkable(self.world, *start_tile)
            if nearest is None:
                return False
            start_tile = nearest

        if allow_adjacent:
            goal_tile = find_nearest_adjacent_walkable(self.world, start_tile, target_tx, target_ty)
        else:
            goal_tile = find_nearest_walkable(self.world, target_tx, target_ty)

        if goal_tile is None:
            return False

        if start_tile == goal_tile:
            cx, cy = tile_center_px(*goal_tile)
            if math.hypot(cx - self.robot.x, cy - self.robot.y) > 2.0:
                self.robot.waypoints = [(cx, cy)]
                self.robot.target_x = cx
                self.robot.target_y = cy
                self.robot.state = "walk"
            else:
                self.robot.waypoints = []
                self.robot.target_x = None
                self.robot.target_y = None
                self.robot.state = "idle"
            return True

        waypoints = find_path(self.world, start_tile, goal_tile)
        if not waypoints:
            return False

        self.robot.waypoints = waypoints
        self.robot.target_x = waypoints[-1][0]
        self.robot.target_y = waypoints[-1][1]
        self.robot.state = "walk"
        return True

    def reorder_pending_task(self, task_id: str, direction: str) -> bool:
        idx = next((i for i, t in enumerate(self.pending_tasks) if t.id == task_id), -1)
        if idx < 0:
            return False
        if direction == "up" and idx > 0:
            self.pending_tasks[idx - 1], self.pending_tasks[idx] = (
                self.pending_tasks[idx],
                self.pending_tasks[idx - 1],
            )
            return True
        if direction == "down" and idx < len(self.pending_tasks) - 1:
            self.pending_tasks[idx + 1], self.pending_tasks[idx] = (
                self.pending_tasks[idx],
                self.pending_tasks[idx + 1],
            )
            return True
        return False

    def _cancel_active_task_cleanly(self) -> None:
        if self.active_task is None:
            return
        task = self.active_task
        if self.carrying_object is not None and self.carrying_origin is not None:
            ox, oy = self.carrying_origin
            self.carrying_object.tx = ox
            self.carrying_object.ty = oy
            self.world.objects[self.carrying_object.id] = self.carrying_object
            self.carrying_object = None
            self.carrying_origin = None
            self.world_dirty = True

        if task.type == "gather" and task.yielded_units > 0:
            self._record_gather_history(task, status="cancelled")

        self._record_outcome(task, "cancelled")
        if self.last_quick_gather_task_id == task.id:
            self.last_quick_gather_task_id = None
        self.active_task = None
        self.work_target = None
        self.robot.waypoints.clear()
        self.robot.target_x = None
        self.robot.target_y = None
        self.robot.state = "idle"

    def cancel_task(self, task_id: str) -> bool:
        if self.active_task and self.active_task.id == task_id:
            self._cancel_active_task_cleanly()
            self._advance_queue()
            return True

        for i, task in enumerate(self.pending_tasks):
            if task.id == task_id:
                self.pending_tasks.pop(i)
                self._record_outcome(task, "cancelled")
                if self.last_quick_gather_task_id == task.id:
                    self.last_quick_gather_task_id = None
                return True
        return False

    def clear_pending_tasks(self) -> None:
        for task in self.pending_tasks:
            self._emit("task_dropped", task, "queue_cleared")
            if self.last_quick_gather_task_id == task.id:
                self.last_quick_gather_task_id = None
        self.pending_tasks.clear()

    def clear_all_tasks(self) -> None:
        """Clear entire queue (active + pending) without removing any already gathered materials."""
        self._end_context = "queue_cleared"
        try:
            for task in self.pending_tasks:
                self._record_outcome(task, "cancelled")
            self.pending_tasks.clear()
            self._cancel_active_task_cleanly()
        finally:
            self._end_context = None
        self.last_quick_gather_task_id = None

    def _advance_queue(self) -> None:
        while self.active_task is None and self.pending_tasks:
            next_task = self.pending_tasks.pop(0)
            if self._activate_task(next_task):
                break

    def _face_tile(self, tx: int, ty: int) -> None:
        cx, cy = tile_center_px(tx, ty)
        dx = cx - self.robot.x
        dy = cy - self.robot.y
        self.robot.direction = _direction_from_delta(dx, dy, self.robot.direction)

    def _award_continuous_gather_yield(self, task: TaskItem) -> None:
        mat_name = task.payload.get("material")
        interval = float(task.payload.get("interval", 1.25))
        if not mat_name or interval <= 0:
            return
        # Ensure target still exists if it's a world object
        obj_id = task.payload.get("objectId")
        if obj_id and obj_id not in self.world.objects:
            return

        total_should_yield = int(math.floor((task.elapsed + 1e-6) / interval))
        delta_units = total_should_yield - task.yielded_units
        if delta_units > 0:
            added = inv.insert(self.robot_inventory, mat_name, delta_units)
            task.yielded_units += added
            if added:
                self.world_dirty = True
                self._emit("items_gathered", task, mat_name, added)
            if added < delta_units:
                # The yield that did not fit was never taken from the resource.
                task.payload["inventoryFull"] = True

    def _step_active_task(self, dt: float) -> None:
        task = self.active_task
        if task is None:
            return

        if task.phase in {"approach", "carry_walk"}:
            task.status = "travelling"
            self.robot.step_movement(self.world, dt)
            if not self.robot.waypoints:
                if task.type == "move":
                    self._record_outcome(task, "completed")
                    self.active_task = None
                    self.robot.state = "idle"
                    self._advance_queue()
                    return

                if task.type == "relocate" and task.phase == "approach":
                    obj_id = task.payload.get("objectId", "")
                    obj = self.world.objects.get(obj_id)
                    if obj is None:
                        self._record_outcome(task, "blocked", "Object missing")
                        self.active_task = None
                        self.robot.state = "idle"
                        self._advance_queue()
                        return
                    task.phase = "pickup"
                    task.status = "working"
                    task.elapsed = 0.0
                    self._face_tile(task.tx, task.ty)
                    self.robot.state = "work"
                    tx_px, ty_px = tile_center_px(task.tx, task.ty)
                    self.work_target = {
                        "tx": task.tx,
                        "ty": task.ty,
                        "x": tx_px,
                        "y": ty_px,
                        "label": f"Lifting {obj.label}",
                        "progress": 0.0,
                        "remaining": round(task.remaining_duration(), 1),
                    }
                    return

                if task.type == "relocate" and task.phase == "carry_walk":
                    task.phase = "drop"
                    task.status = "working"
                    task.elapsed = 0.0
                    dtx = int(task.payload.get("destTx", task.tx))
                    dty = int(task.payload.get("destTy", task.ty))
                    self._face_tile(dtx, dty)
                    self.robot.state = "work"
                    dx_px, dy_px = tile_center_px(dtx, dty)
                    self.work_target = {
                        "tx": dtx,
                        "ty": dty,
                        "x": dx_px,
                        "y": dy_px,
                        "label": "Setting down",
                        "progress": 0.0,
                        "remaining": round(task.remaining_duration(), 1),
                    }
                    return

                # Arrived at target: start working countdown now (NOT while travelling!)
                if task.type == "gather" and task.payload.get("objectId"):
                    if task.payload["objectId"] not in self.world.objects:
                        self._record_outcome(task, "blocked", "Resource unavailable")
                        self.active_task = None
                        self.robot.state = "idle"
                        self._advance_queue()
                        return

                task.phase = "work"
                task.status = "working"
                task.elapsed = 0.0
                self._face_tile(task.tx, task.ty)
                self.robot.state = "work"
                tx_px, ty_px = tile_center_px(task.tx, task.ty)
                self.work_target = {
                    "tx": task.tx,
                    "ty": task.ty,
                    "x": tx_px,
                    "y": ty_px,
                    "label": task.label,
                    "progress": 0.0,
                    "remaining": round(task.remaining_duration(), 1),
                }
            return

        # Working phase (gravitational beam engaged)
        task.status = "working"
        prev_elapsed = task.elapsed
        task.elapsed = min(task.duration, task.elapsed + dt)
        task.work_elapsed += max(0.0, task.elapsed - prev_elapsed)
        self.robot.state = "work"

        if task.type == "gather":
            self._award_continuous_gather_yield(task)
            material = task.payload.get("material")
            if task.payload.get("inventoryFull") or (
                material in ITEM_CATALOG and self.robot_inventory.room_for(material) <= 0
            ):
                self._finish_gather_inventory_full(task)
                return

        if self.work_target is not None:
            self.work_target["progress"] = round(task.progress(), 3)
            self.work_target["remaining"] = round(task.remaining_duration(), 1)

        if task.elapsed + 1e-6 < task.duration:
            return

        # Work phase completed
        if task.type == "relocate" and task.phase == "pickup":
            obj_id = task.payload.get("objectId", "")
            obj = self.world.objects.pop(obj_id, None)
            if obj is None:
                self._record_outcome(task, "blocked", "Object missing")
                self.active_task = None
                self.work_target = None
                self.robot.state = "idle"
                self._advance_queue()
                return

            self.carrying_object = obj
            self.carrying_origin = (obj.tx, obj.ty)
            self.world_dirty = True
            self.work_target = None
            task.phase = "carry_walk"
            task.status = "travelling"
            task.elapsed = 0.0
            dtx = int(task.payload.get("destTx", task.tx))
            dty = int(task.payload.get("destTy", task.ty))
            if not self._route_robot_to(dtx, dty, allow_adjacent=True):
                self.world.objects[obj.id] = obj
                self.carrying_object = None
                self.carrying_origin = None
                self.world_dirty = True
                self._record_outcome(task, "blocked", "Destination blocked")
                self.active_task = None
                self.robot.state = "idle"
                self._advance_queue()
            return

        if task.type == "relocate" and task.phase == "drop":
            dtx = int(task.payload.get("destTx", task.tx))
            dty = int(task.payload.get("destTy", task.ty))
            obj = self.carrying_object
            origin = self.carrying_origin
            if obj is not None:
                if self.world.can_place_object(
                    obj.kind,
                    obj.layer,
                    dtx,
                    dty,
                    obj.footprint_w,
                    obj.footprint_h,
                    obj.edge_side,
                ):
                    obj.tx = dtx
                    obj.ty = dty
                    self.world.objects[obj.id] = obj
                    if obj.layer == "item_host":
                        for child in self.world.get_hosted_items(obj.id):
                            child.tx = dtx
                            child.ty = dty
                elif self.carrying_origin is not None:
                    obj.tx, obj.ty = self.carrying_origin
                    self.world.objects[obj.id] = obj

            self.carrying_object = None
            self.carrying_origin = None
            self.work_target = None
            self.world_dirty = True
            if obj is not None:
                if origin is not None and (obj.tx, obj.ty) != origin:
                    self._emit("world_changed", task, "relocated", obj.kind, obj.id, origin, (obj.tx, obj.ty))
                self._record_activity_history(
                    task=task,
                    action="Relocated",
                    icon_kind="interact",
                    resource=obj.kind,
                    resource_label=obj.label,
                    quantity=1,
                    status="completed",
                )
            self._record_outcome(task, "completed")
            self.active_task = None
            self.robot.state = "idle"
            self._advance_queue()
            return

        if task.type == "gather":
            self._record_gather_history(task, status="completed")
        else:
            self._complete_work_task(task)
        self._record_outcome(task, "completed")
        if self.last_quick_gather_task_id == task.id:
            self.last_quick_gather_task_id = None
        self.work_target = None
        self.active_task = None
        self.robot.state = "idle"
        self._advance_queue()

    def _complete_work_task(self, task: TaskItem) -> None:
        if task.type == "process":
            recipe = RECIPE_LOOKUP.get(task.payload.get("recipe", ""))
            if recipe and self._consume_materials(recipe["input"]):
                for mat_name, qty in recipe["output"].items():
                    self._give_to_robot(mat_name, int(qty))
                    meta = MATERIAL_HISTORY_META.get(mat_name)
                    if meta is not None:
                        action, icon_kind, singular, plural = meta
                        res_label = singular if qty == 1 else plural
                    else:
                        action = "Crafted"
                        icon_kind = "workbench"
                        res_label = mat_name.replace("_", " ")
                    self._record_activity_history(
                        task=task,
                        action=action,
                        icon_kind=icon_kind,
                        resource=mat_name,
                        resource_label=res_label,
                        quantity=int(qty),
                        status="completed",
                    )
                self.world_dirty = True
            return

        if task.type == "construct":
            kind = task.payload.get("kind", "")
            entry = BUILD_LOOKUP.get(kind)
            if not entry:
                return
            edge_side = task.payload.get("edgeSide")
            if not self.world.can_place_object(kind, entry["layer"], task.tx, task.ty, edge_side=edge_side):
                return
            if self._consume_materials(entry.get("cost", {})):
                built = self.world.add_object(kind, task.tx, task.ty, edge_side=edge_side)
                self._emit("world_changed", task, "constructed", kind, built.id, None, (task.tx, task.ty))
                self._record_activity_history(
                    task=task,
                    action="Built",
                    icon_kind="construct",
                    resource=kind,
                    resource_label=str(entry.get("label", kind)),
                    quantity=1,
                    status="completed",
                )
                self.world_dirty = True
            return

        if task.type == "place":
            kind = task.payload.get("kind", "")
            entry = BUILD_LOOKUP.get(kind)
            if not entry:
                return
            hosts = self.world.get_objects_at(task.tx, task.ty, layer="item_host")
            if not hosts:
                return
            host = hosts[0]
            existing_hosted = self.world.get_hosted_items(host.id)
            if len(existing_hosted) >= 2:
                return
            attach_x = -2.5 if len(existing_hosted) == 0 else 2.5
            attach_y = -4.0
            if self._consume_materials(entry.get("cost", {})):
                placed = self.world.add_object(
                    kind,
                    task.tx,
                    task.ty,
                    host_id=host.id,
                    attach_x=attach_x,
                    attach_y=attach_y,
                )
                self._emit("world_changed", task, "placed", kind, placed.id, None, (task.tx, task.ty))
                self._record_activity_history(
                    task=task,
                    action="Placed",
                    icon_kind="construct",
                    resource=kind,
                    resource_label=str(entry.get("label", kind)),
                    quantity=1,
                    status="completed",
                )
                self.world_dirty = True
            return

        if task.type == "remove":
            obj_id = task.payload.get("objectId", "")
            obj = self.world.objects.get(obj_id)
            if obj and OBJECT_METADATA.get(obj.kind, {}).get("removable", True):
                obj_kind = obj.kind
                obj_label = obj.label
                self.world.remove_object(obj_id)
                self._emit("world_changed", task, "removed", obj_kind, obj_id, (obj.tx, obj.ty), None)
                self._record_activity_history(
                    task=task,
                    action="Removed",
                    icon_kind="interact",
                    resource=obj_kind,
                    resource_label=obj_label,
                    quantity=1,
                    status="completed",
                )
                self.world_dirty = True
            return

    def handle_player_move_intent(self, world_x: float, world_y: float) -> Optional[Tuple[float, float]]:
        """Manual movement helper: moves only when idle (queue empty and no active task)."""
        tx, ty = px_to_tile(world_x, world_y)
        goal = self.start_manual_move(tx, ty)
        if goal is None:
            return None
        return tile_center_px(*goal)

    def _pick_animal_wander_target(self, animal: MovingEntity) -> None:
        zone = animal.home_zone
        if zone is None:
            return

        current_tile = px_to_tile(animal.x, animal.y)
        candidates: List[Tuple[int, int]] = []
        for ty in range(zone["min_ty"], zone["max_ty"] + 1):
            for tx in range(zone["min_tx"], zone["max_tx"] + 1):
                if not self.world.is_walkable_tile(tx, ty):
                    continue
                dist = abs(tx - current_tile[0]) + abs(ty - current_tile[1])
                if 2 <= dist <= 7:
                    candidates.append((tx, ty))

        if not candidates:
            animal.idle_timer = random.uniform(1.5, 3.0)
            return

        random.shuffle(candidates)
        for dest_tile in candidates[:6]:
            waypoints = find_path(self.world, current_tile, dest_tile, bounds=zone)
            if waypoints:
                animal.waypoints = waypoints
                animal.target_x = waypoints[-1][0]
                animal.target_y = waypoints[-1][1]
                animal.state = "walk"
                return

        animal.idle_timer = random.uniform(1.5, 3.0)

    def step(self, dt: float = TICK_DT) -> None:
        self.tick_count += 1
        self.sim_time += dt
        self._prune_outcomes()
        if self.active_task is not None:
            self._step_active_task(dt)
        elif self.robot.state == "walk" and self.robot.waypoints:
            # Manual non-queued movement while no task is active
            self.robot.step_movement(self.world, dt)
            if not self.robot.waypoints:
                self.robot.state = "idle"
                self.manual_move_target = None

        for animal in self.animals:
            if animal.state == "walk" and animal.waypoints:
                animal.step_movement(self.world, dt)
                if animal.state == "idle":
                    animal.idle_timer = random.uniform(1.8, 4.4)
            else:
                animal.idle_timer -= dt
                if animal.idle_timer <= 0.0:
                    self._pick_animal_wander_target(animal)
        self._emit("stepped", dt)

    # ---- physical inventory and storage ------------------------------------------------------
    # Every player intent below is validated here and runs through the shared operations in
    # inventory.py. None of them adds, removes or changes an instruction in the task queue.

    def _robot_tile(self) -> Tuple[int, int]:
        return px_to_tile(self.robot.x, self.robot.y)

    def _in_reach(self, tile: Optional[Tuple[int, int]]) -> bool:
        if tile is None:
            return False
        rx, ry = self._robot_tile()
        return max(abs(rx - tile[0]), abs(ry - tile[1])) <= INTERACTION_RANGE_TILES

    def _container_object(self, container_id: str) -> Optional[WorldObject]:
        obj = self.world.objects.get(container_id)
        if obj is None and self.carrying_object is not None and self.carrying_object.id == container_id:
            return self.carrying_object
        return obj

    def _container_tile(self, container_id: str) -> Optional[Tuple[int, int]]:
        obj = self.world.objects.get(container_id)  # a box being carried is out of reach
        return (obj.tx, obj.ty) if obj is not None else None

    def _resolve_inventory(self, inv_id: Any) -> Optional[Tuple[Inventory, str, Optional[Tuple[int, int]]]]:
        """(inventory, kind, tile) for an id; the robot's own inventory has no tile."""
        if inv_id == "robot":
            return self.robot_inventory, "robot", None
        if isinstance(inv_id, str) and inv_id in self.containers:
            return self.containers[inv_id].inventory, "storage", self._container_tile(inv_id)
        if isinstance(inv_id, str) and inv_id in self.piles:
            pile = self.piles[inv_id]
            return pile.inventory, "ground", (pile.tx, pile.ty)
        return None

    def _inventory_name(self, inv_id: str) -> str:
        if inv_id == "robot":
            return self.robot.name
        if inv_id in self.containers:
            return self.containers[inv_id].name
        return "The ground"

    @staticmethod
    def _plural(item: str) -> str:
        return str(ITEM_CATALOG.get(item, {}).get("plural", item))

    def _valid_drop_tile(self, tx: Any, ty: Any) -> bool:
        return (
            isinstance(tx, int)
            and isinstance(ty, int)
            and self.world.in_active_bounds(tx, ty)
            and self.world.is_walkable_tile(tx, ty)
        )

    def _new_pile(self, tx: int, ty: int) -> GroundPile:
        pid = f"pile_{self._next_pile_num}"
        self._next_pile_num += 1
        pile = GroundPile(inventory=Inventory(id=pid, kind="ground", capacity=1), tx=tx, ty=ty)
        self.piles[pid] = pile
        return pile

    def _piles_for(self, item: str, tile: Tuple[int, int]) -> List[GroundPile]:
        """Piles of this item on the tile with room left, then a fresh pile."""
        found = [
            p
            for p in self.piles.values()
            if (p.tx, p.ty) == tile and p.inventory.count(item) > 0 and p.inventory.room_for(item) > 0
        ]
        return found

    def _prune_piles(self) -> None:
        for pid in [pid for pid, p in self.piles.items() if p.inventory.is_empty()]:
            del self.piles[pid]

    def _spill_to_ground(self, item: str, qty: int, tile: Tuple[int, int]) -> int:
        """Place newly produced items that did not fit on the robot in piles on the tile."""
        left = qty
        for pile in self._piles_for(item, tile):
            n = inv.insert(pile.inventory, item, left)
            if n:
                self._emit("items_manufactured", item, n, "pile", pile.inventory.id)
            left -= n
        while left > 0:
            pile = self._new_pile(*tile)
            n = inv.insert(pile.inventory, item, left)
            if n:
                self._emit("items_manufactured", item, n, "pile", pile.inventory.id)
            left -= n
        self.world_dirty = True
        return qty - left

    def _move_to_ground(self, from_slot: int, item: str, qty: int, tile: Tuple[int, int], all_but_one: bool) -> int:
        """Drop from the robot onto a tile through the shared transfer, so locks hold."""
        moved = 0
        targets = self._piles_for(item, tile)
        while moved < qty:
            pile = targets.pop(0) if targets else self._new_pile(*tile)
            n = inv.transfer(
                self.robot_inventory, pile.inventory, item, qty - moved, from_slot=from_slot, all_but_one=all_but_one
            )
            if n <= 0:
                break
            self._emit("items_moved", item, n, "robot", "robot", "pile", pile.inventory.id)
            moved += n
        self._prune_piles()
        return moved

    def _refusal(self, src: Inventory, dst: Inventory, dst_id: str, item: str, all_but_one: bool) -> str:
        if not dst.accepts(item):
            return f"{self._inventory_name(dst_id)} does not accept {self._plural(item).lower()}"
        if dst.room_for(item) <= 0:
            return f"No room for {self._plural(item).lower()}"
        if src.count(item) > 0 and src.removable(item, all_but_one) <= 0:
            return f"The last {str(ITEM_CATALOG[item]['label']).lower()} stays"
        return "Nothing moved"

    def handle_inventory_command(self, msg: Dict[str, Any]) -> Dict[str, Any]:
        """Validate and run one inventory or storage intent; returns the result for the sender."""
        kind = str(msg.get("type", ""))
        result: Dict[str, Any] = {"type": "inventory:result", "request": kind, "ok": False, "moved": 0, "notice": None}
        handler = {
            "inventory:transfer": self._cmd_transfer,
            "inventory:bulk": self._cmd_bulk,
            "inventory:lock": self._cmd_lock,
            "inventory:drop": self._cmd_drop,
            "inventory:collect": self._cmd_collect,
            "storage:configure": self._cmd_configure,
            "storage:approach": self._cmd_approach,
        }.get(kind)
        if handler is None:
            result["notice"] = "Unknown request"
            return result
        handler(msg, result)
        if result["ok"]:
            self.world_dirty = True
        return result

    @staticmethod
    def _int(value: Any) -> Optional[int]:
        return value if isinstance(value, int) and not isinstance(value, bool) else None

    def _cmd_transfer(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        src_ref = self._resolve_inventory(msg.get("from"))
        dst_ref = self._resolve_inventory(msg.get("to"))
        from_slot = self._int(msg.get("fromSlot"))
        to_slot = self._int(msg.get("toSlot"))
        qty = self._int(msg.get("qty"))
        all_but_one = msg.get("allButOne") is True
        if src_ref is None or dst_ref is None:
            result["notice"] = "That storage is no longer there"
            return
        if from_slot is None or qty is None or qty <= 0:
            result["notice"] = "Invalid amount"
            return
        src, src_kind, src_tile = src_ref
        dst, dst_kind, dst_tile = dst_ref
        for kind_, tile in ((src_kind, src_tile), (dst_kind, dst_tile)):
            if kind_ != "robot" and not self._in_reach(tile):
                result["notice"] = "Too far away. Move LuxBot next to it first"
                return
        if not (0 <= from_slot < src.capacity) or src.slots[from_slot] is None:
            result["notice"] = "That slot is empty now"
            return
        item = src.slots[from_slot].item  # type: ignore[union-attr]

        if src is dst:
            if src_kind == "ground" or to_slot is None:
                result["notice"] = "Invalid move"
                return
            moved = inv.rearrange(src, from_slot, to_slot, qty)
            result.update(ok=moved > 0, moved=moved, notice=None if moved else "Cannot place it there")
            return

        if "robot" not in (src_kind, dst_kind) or dst_kind == "ground":
            result["notice"] = "Items move between LuxBot and one storage at a time"
            return
        moved = inv.transfer(src, dst, item, qty, from_slot=from_slot, to_slot=to_slot, all_but_one=all_but_one)
        if moved:
            self._emit("items_moved", item, moved, src_kind, src.id, dst_kind, dst.id)
        self._prune_piles()
        result.update(ok=moved > 0, moved=moved, item=item)
        if moved == 0:
            result["notice"] = self._refusal(src, dst, str(msg.get("to")), item, all_but_one)
        elif moved < qty:
            result["notice"] = f"Moved {moved} of {qty}; the rest stayed put"

    def _cmd_bulk(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        cid = msg.get("containerId")
        direction = msg.get("direction")
        if not isinstance(cid, str) or cid not in self.containers or direction not in ("give", "receive"):
            result["notice"] = "That storage is no longer there"
            return
        if not self._in_reach(self._container_tile(cid)):
            result["notice"] = "Too far away. Move LuxBot next to it first"
            return
        box = self.containers[cid].inventory
        src, dst = (self.robot_inventory, box) if direction == "give" else (box, self.robot_inventory)
        moved = inv.transfer_all(src, dst, matching=msg.get("matching") is True, all_but_one=msg.get("allButOne") is True)
        src_kind, dst_kind = ("robot", "storage") if direction == "give" else ("storage", "robot")
        for moved_item, n in moved.items():
            if n:
                self._emit("items_moved", moved_item, n, src_kind, src.id, dst_kind, dst.id)
        total = sum(moved.values())
        result.update(ok=total > 0, moved=total, items=moved)
        if total == 0:
            result["notice"] = "Nothing to move" if src.is_empty() else "Nothing could move"

    def _cmd_lock(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        ref = self._resolve_inventory(msg.get("inventoryId"))
        item = msg.get("item")
        if ref is None or ref[1] == "ground" or not inv.is_item(item):
            result["notice"] = "Cannot lock that"
            return
        target, kind_, tile = ref
        if kind_ != "robot" and not self._in_reach(tile):
            result["notice"] = "Too far away. Move LuxBot next to it first"
            return
        target.toggle_lock(str(item))
        result.update(ok=True, locked=item in target.locks, item=item)

    def _cmd_drop(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        from_slot = self._int(msg.get("fromSlot"))
        qty = self._int(msg.get("qty"))
        robot = self.robot_inventory
        if from_slot is None or qty is None or qty <= 0 or not (0 <= from_slot < robot.capacity):
            result["notice"] = "Invalid amount"
            return
        slot = robot.slots[from_slot]
        if slot is None:
            result["notice"] = "That slot is empty now"
            return
        tx, ty = msg.get("tx"), msg.get("ty")
        if self._valid_drop_tile(tx, ty) and self._in_reach((tx, ty)):  # type: ignore[arg-type]
            tile = (int(tx), int(ty))  # type: ignore[arg-type]
        else:
            tile = self._robot_tile()
            if not self._valid_drop_tile(*tile):
                result["notice"] = "Nowhere to put it down here"
                return
        item = slot.item
        moved = self._move_to_ground(from_slot, item, qty, tile, msg.get("allButOne") is True)
        result.update(ok=moved > 0, moved=moved, item=item, tx=tile[0], ty=tile[1])
        if moved == 0:
            result["notice"] = f"The last {str(ITEM_CATALOG[item]['label']).lower()} stays"
        elif moved < qty:
            result["notice"] = f"Dropped {moved} of {qty}; the rest stayed with LuxBot"

    def _cmd_collect(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        pid = msg.get("pileId")
        if not isinstance(pid, str) or pid not in self.piles:
            result["notice"] = "Those items are gone"
            return
        pile = self.piles[pid]
        if not self._in_reach((pile.tx, pile.ty)):
            result["notice"] = "Too far away. Move LuxBot next to it first"
            return
        slot = pile.inventory.slots[0]
        if slot is None:
            self._prune_piles()
            result["notice"] = "Those items are gone"
            return
        qty = self._int(msg.get("qty"))
        qty = slot.qty if qty is None or qty <= 0 else qty
        item = slot.item
        moved = inv.transfer(pile.inventory, self.robot_inventory, item, qty, from_slot=0, to_slot=self._int(msg.get("toSlot")))
        if moved:
            self._emit("items_moved", item, moved, "ground", pile.inventory.id, "robot", "robot")
        self._prune_piles()
        result.update(ok=moved > 0, moved=moved, item=item)
        if moved == 0:
            result["notice"] = self._refusal(pile.inventory, self.robot_inventory, "robot", item, False)
        elif moved < qty:
            result["notice"] = f"Picked up {moved}; the rest stays on the ground"

    def _cmd_configure(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        cid = msg.get("containerId")
        if not isinstance(cid, str) or cid not in self.containers:
            result["notice"] = "That storage is no longer there"
            return
        if not self._in_reach(self._container_tile(cid)):
            result["notice"] = "Too far away. Move LuxBot next to it first"
            return
        box = self.containers[cid]
        if "name" in msg:
            box.name = clean_name(msg.get("name")) or "Storage Box"
        if "color" in msg:
            if msg.get("color") not in COLOR_IDS:
                result["notice"] = "Unknown colour"
                return
            box.color = str(msg.get("color"))
        if "filter" in msg:
            chosen = msg.get("filter")
            if not isinstance(chosen, list):
                result["notice"] = "Invalid filter"
                return
            box.inventory.set_player_filter(i for i in chosen if isinstance(i, str))
        result.update(ok=True, containerId=cid)

    def _cmd_approach(self, msg: Dict[str, Any], result: Dict[str, Any]) -> None:
        cid = msg.get("containerId")
        if not isinstance(cid, str) or cid not in self.containers:
            result["notice"] = "That storage is no longer there"
            return
        tile = self._container_tile(cid)
        result["containerId"] = cid
        if self._in_reach(tile):
            result.update(ok=True, inReach=True)
            return
        if tile is None:
            result["notice"] = "That box is being carried"
            return
        if self.has_assigned_work():
            result["notice"] = "LuxBot is busy with its instructions. The box is out of reach"
            return
        if not self._route_robot_to(tile[0], tile[1], allow_adjacent=True):
            result["notice"] = "LuxBot cannot reach that box"
            return
        self.manual_move_target = px_to_tile(*self.robot.waypoints[-1]) if self.robot.waypoints else None
        result.update(ok=True, travelling=True)

    def get_inventory_payload(self) -> Dict[str, Any]:
        containers = []
        for cid, box in self.containers.items():
            obj = self._container_object(cid)
            if obj is not None:
                containers.append(box.to_dict(obj.tx, obj.ty) | {"carried": obj.id not in self.world.objects})
        return {
            "inventory": self.robot_inventory.to_dict(),
            "containers": containers,
            "piles": [p.to_dict() for p in self.piles.values()],
            "materials": self.materials,
        }

    def get_task_queue_snapshot(self) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        if self.active_task is not None:
            items.append(self.active_task.to_dict())
        for task in self.pending_tasks:
            items.append(task.to_dict())
        return items

    def get_recent_outcomes_snapshot(self) -> List[Dict[str, Any]]:
        self._prune_outcomes()
        return [
            {
                "id": o["id"],
                "type": o["type"],
                "label": o["label"],
                "tx": o["tx"],
                "ty": o["ty"],
                "status": o["status"],
                "resourceKind": o.get("resourceKind"),
                "reason": o.get("reason"),
            }
            for o in self.recent_outcomes
        ]

    def get_robot_snapshot(self) -> Dict[str, Any]:
        snap = self.robot.to_snapshot()
        snap["carrying"] = self.carrying_object.to_dict() if self.carrying_object else None
        snap["workTarget"] = self.work_target
        return snap

    def get_world_init_payload(self) -> Dict[str, Any]:
        return {
            "type": "world:init",
            "tick": self.tick_count,
            "t": round(time.monotonic(), 4),
            "map": {
                "width": STARTING_WIDTH,
                "height": STARTING_HEIGHT,
                "tileSize": TILE_SIZE,
                "chunkSize": CHUNK_SIZE,
                "activeBounds": ACTIVE_BOUNDS,
                "tiles": self.world.export_ground_rows(),
                "objects": self.world.export_objects(),
                "infrastructureLayers": list(INFRASTRUCTURE_LAYERS),
            },
            "player": self.get_robot_snapshot(),
            "animals": [animal.to_snapshot() for animal in self.animals],
            **self.get_inventory_payload(),
            "taskQueue": self.get_task_queue_snapshot(),
            "queueCapacity": self.get_queue_capacity_snapshot(),
            "recentOutcomes": self.get_recent_outcomes_snapshot(),
            "activityHistory": self.get_activity_history_snapshot(),
            "catalog": {
                "items": ITEM_CATALOG,
                "containerColors": CONTAINER_COLORS,
                "build": BUILD_CATALOG,
                "plant": PLANT_CATALOG,
                "hosted": HOSTED_ITEM_CATALOG,
                "process": PROCESS_RECIPES,
                "harvestRates": {
                    **{
                        k: {"material": v["yield"][0], "interval": v.get("yield_interval", 1.25)}
                        for k, v in OBJECT_METADATA.items()
                        if "yield" in v
                    },
                    **{
                        k: {"material": v["yield"][0], "interval": v.get("yield_interval", 1.25)}
                        for k, v in GROUND_HARVEST_METADATA.items()
                    },
                },
            },
        }

    def get_state_update_payload(self) -> Dict[str, Any]:
        return {
            "type": "state:update",
            "tick": self.tick_count,
            "t": round(time.monotonic(), 4),
            "player": self.get_robot_snapshot(),
            "animals": [animal.to_snapshot() for animal in self.animals],
            "taskQueue": self.get_task_queue_snapshot(),
            "queueCapacity": self.get_queue_capacity_snapshot(),
            "recentOutcomes": self.get_recent_outcomes_snapshot(),
        }

    def get_world_delta_payload(self) -> Dict[str, Any]:
        return {
            "type": "world:delta",
            "tick": self.tick_count,
            "objects": self.world.export_objects(),
            **self.get_inventory_payload(),
            "taskQueue": self.get_task_queue_snapshot(),
            "queueCapacity": self.get_queue_capacity_snapshot(),
            "recentOutcomes": self.get_recent_outcomes_snapshot(),
            "activityHistory": self.get_activity_history_snapshot(),
        }
