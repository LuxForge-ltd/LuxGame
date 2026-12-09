"""Turns what happens in the simulation into statistics records.

The simulation calls these methods through ``WorldSimulation._emit`` (which swallows any error).
Each method builds a small dict and hands it to ``submit``; nothing here touches the disk or the
network. Records carry their own ids and absolute values, so writing one twice changes nothing.

Every event of a timeline gets the next ``seq`` number when it is made, even if it is later
lost, so a recorded gap names exactly which events are missing.
"""

from __future__ import annotations

import math
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from ..world_map import TILE_SIZE
from .ids import uuid7

DEFAULT_WORLD_ID = "00000000-0000-7000-8000-000000000002"

POSITION_SAMPLE_S = 30.0     # a sample row at most every 30 s of simulation time
POSITION_MIN_MOVE = 0.25     # ... and only if LuxBot moved more than a quarter tile
WAYPOINT_MIN_GAP_S = 2.0     # at most one path-corner row per 2 s

_WORK_METRIC = {"gather": "robot.seconds.gathering", "process": "robot.seconds.crafting",
                "construct": "robot.seconds.constructing", "place": "robot.seconds.constructing"}
_INVENTORY_KIND = {"robot": "robot", "storage": "container", "ground": "pile", "pile": "pile",
                   "container": "container"}


def iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).isoformat()


def utc_hour(t: float) -> float:
    return math.floor(t / 3600.0) * 3600.0


def r3(value: float) -> float:
    return round(float(value), 3)


@dataclass
class _Instruction:
    id: str
    issued_sim: float
    issued_wall: float
    actor: tuple[str | None, str | None]
    task_type: str
    consumed: bool = False
    world_changed: bool = False
    history: dict[str, Any] | None = None
    ended: bool = False


@dataclass
class _Bucket:
    sim_from: float
    hour_start: float
    values: dict[str, float] = field(default_factory=dict)
    sim_to: float = 0.0

    def add(self, metric: str, amount: float) -> None:
        if amount:
            self.values[metric] = self.values.get(metric, 0.0) + amount


class StatsRecorder:
    """One recorder per API run and timeline."""

    def __init__(
        self,
        submit: Callable[[dict[str, Any]], None],
        *,
        game_version: str,
        api_run_id: str | None = None,
        world_id: str = DEFAULT_WORLD_ID,
        clock: Callable[[], float] = time.time,
        git_commit: str | None = None,
        host: str | None = None,
    ) -> None:
        self._submit = submit
        self.clock = clock
        self.game_version = game_version
        self.git_commit = git_commit
        self.host = host
        self.api_run_id = api_run_id or uuid7()
        self.world_id = world_id
        self.timeline_id = uuid7()
        self.period_id = uuid7()
        self.seq = 0
        self.actor: tuple[str | None, str | None] = (None, None)
        self.failures = 0
        self._instructions: dict[str, _Instruction] = {}
        self._started_wall = 0.0
        self._bucket: _Bucket | None = None
        self._last_xy: tuple[float, float] | None = None       # previous step, in tiles
        self._stored_xy: tuple[float, float] | None = None     # last position row
        self._last_sample_sim = 0.0
        self._last_waypoint_sim = -WAYPOINT_MIN_GAP_S
        self._path: tuple[int, tuple[float, float] | None, tuple[float, float] | None] = (0, None, None)
        self._segment_from: tuple[float, float] | None = None
        self.started = False

    # ---- plumbing ------------------------------------------------------------------------------

    def submit(self, record: dict[str, Any]) -> None:
        self._submit(record)

    def failed(self, _sim: Any, event: str = "") -> None:
        self.failures += 1

    def _event(self, op: str, sim: Any, actor: tuple[str | None, str | None] | None = None,
               **fields: Any) -> dict[str, Any]:
        self.seq += 1
        session_id, player_id = actor if actor is not None else self.actor
        record = {
            "op": op,
            "id": uuid7(),
            "world_id": self.world_id,
            "timeline_id": self.timeline_id,
            "api_run_id": self.api_run_id,
            "session_id": session_id,
            "player_id": player_id,
            "occurred_at": iso(self.clock()),
            "sim_seconds": r3(sim.sim_time) if sim is not None else 0.0,
            "seq": self.seq,
        }
        record.update(fields)
        self.submit(record)
        return record

    def _active(self, sim: Any) -> _Instruction | None:
        task = getattr(sim, "active_task", None)
        return self._instructions.get(task.id) if task is not None else None

    # ---- run lifecycle -------------------------------------------------------------------------

    def start(self, sim: Any) -> None:
        """The API run, its new root timeline, the simulation period and the starting inventory."""
        now = self.clock()
        self._started_wall = now
        self.submit({"op": "api_run_start", "id": self.api_run_id, "started_at": iso(now),
                     "game_version": self.game_version, "git_commit": self.git_commit, "host": self.host})
        # The writer picks 'genesis' for the world's first timeline and 'reset' afterwards.
        self.submit({"op": "timeline", "id": self.timeline_id, "world_id": self.world_id,
                     "api_run_id": self.api_run_id, "created_at": iso(now)})
        self.submit(self._period(sim, now, None))
        for inv_id, kind, inventory in self._inventories(sim):
            for item, qty in sorted(_counts(inventory).items()):
                if qty > 0:
                    self.seq += 1
                    self.submit({
                        "op": "item_event", "id": uuid7(), "world_id": self.world_id,
                        "timeline_id": self.timeline_id, "api_run_id": self.api_run_id,
                        "session_id": None, "player_id": None, "occurred_at": iso(now),
                        "sim_seconds": 0.0, "seq": self.seq, "instruction_id": None,
                        "item": item, "quantity": int(qty), "kind": "initial", "purpose": None,
                        "from_kind": None, "from_id": None, "to_kind": kind, "to_id": inv_id,
                    })
        x, y = sim.robot.x / TILE_SIZE, sim.robot.y / TILE_SIZE
        self._last_xy = self._stored_xy = self._segment_from = (x, y)
        self._last_sample_sim = sim.sim_time
        self._position(sim, "start", x, y)
        self._bucket = _Bucket(sim_from=r3(sim.sim_time), hour_start=utc_hour(now), sim_to=r3(sim.sim_time))
        self.started = True

    def _period(self, sim: Any, now: float, end_reason: str | None) -> dict[str, Any]:
        return {
            "op": "simulation_period", "id": self.period_id, "world_id": self.world_id,
            "timeline_id": self.timeline_id, "api_run_id": self.api_run_id,
            "started_at": iso(self._started_wall), "checkpoint_at": iso(now),
            "ended_at": iso(now) if end_reason else None, "end_reason": end_reason,
            "sim_seconds_start": 0.0, "sim_seconds_end": r3(sim.sim_time),
            "wall_seconds": r3(max(0.0, now - self._started_wall)),
        }

    def checkpoint(self, sim: Any) -> None:
        """Every minute: the period checkpoint and the current metric bucket (absolute values)."""
        if not self.started:
            return
        self.submit(self._period(sim, self.clock(), None))
        self._flush_bucket()

    def shutdown(self, sim: Any) -> None:
        """Instructions still queued are abandoned; the period and the run end cleanly."""
        if not self.started:
            return
        tasks = ([sim.active_task] if sim.active_task is not None else []) + list(sim.pending_tasks)
        for task in tasks:
            self._end(sim, task, "abandoned", "server_stop")
        self._flush_bucket()
        now = self.clock()
        self.submit(self._period(sim, now, "shutdown"))
        self.submit({"op": "api_run_end", "id": self.api_run_id, "ended_at": iso(now), "end_reason": "shutdown"})
        self.started = False

    @staticmethod
    def _inventories(sim: Any) -> list[tuple[str, str, Any]]:
        found = [("robot", "robot", sim.robot_inventory)]
        found += [(cid, "container", box.inventory) for cid, box in sim.containers.items()]
        return found

    # ---- instructions --------------------------------------------------------------------------

    def task_issued(self, sim: Any, task: Any) -> None:
        if task.id in self._instructions:
            return
        payload = task.payload or {}
        subject = payload.get("material") or payload.get("resourceKind") or payload.get("recipe") or payload.get("kind")
        if subject is None and payload.get("objectId"):
            obj = sim.world.objects.get(payload["objectId"])
            subject = obj.kind if obj is not None else None
        queue = ([sim.active_task] if sim.active_task is not None else []) + list(sim.pending_tasks)
        record = self._event(
            "instruction", sim,
            task_id=task.id, task_type=task.type, subject=str(subject) if subject else None,
            tile_x=int(task.tx), tile_y=int(task.ty), requested_seconds=float(task.duration),
            queue_length_at_issue=min(len(queue), 32767),
            queue_seconds_at_issue=float(sim.get_used_capacity_seconds()),
        )
        self._instructions[task.id] = _Instruction(
            id=record["id"], issued_sim=record["sim_seconds"], issued_wall=self.clock(),
            actor=self.actor, task_type=task.type,
        )

    def history_entry(self, sim: Any, task: Any, entry: dict[str, Any]) -> None:
        state = self._instructions.get(task.id)
        if state is not None:
            state.history = dict(entry)

    def task_outcome(self, sim: Any, task: Any, status: str, reason: str | None) -> None:
        state = self._instructions.get(task.id)
        if state is None or state.ended:
            return  # refused before it was issued
        worked = float(getattr(task, "work_elapsed", 0.0) or 0.0)
        did_work = worked > 0.0 or getattr(task, "yielded_units", 0) > 0
        if status == "completed":
            outcome, end_reason = "completed", None
            if task.type == "process" and not state.consumed:
                outcome, end_reason = "failed", "missing_materials"
            elif task.type in ("construct", "place") and not state.world_changed:
                outcome, end_reason = "failed", "missing_materials" if not state.consumed else "target_gone"
            elif task.type == "remove" and not state.world_changed:
                outcome, end_reason = "failed", "target_gone"
            elif task.type == "relocate" and not state.world_changed:
                outcome, end_reason = "failed", "unreachable"
        elif status == "cancelled":
            end_reason = "queue_cleared" if getattr(sim, "_end_context", None) == "queue_cleared" else "cancelled_by_player"
            outcome = "partial" if did_work else "cancelled"
        else:
            text = (reason or "").lower()
            if "inventory full" in text:
                end_reason = "inventory_full"
                self._event("gameplay_event", sim, actor=state.actor, kind="inventory_full",
                            payload={"taskId": task.id, "item": (task.payload or {}).get("material")})
            elif "missing" in text or "unavailable" in text or "gone" in text:
                end_reason = "target_gone"
            else:
                end_reason = "unreachable"
            outcome = "partial" if did_work else "failed"
        self._end(sim, task, outcome, end_reason)

    def task_dropped(self, sim: Any, task: Any, end_reason: str) -> None:
        state = self._instructions.get(task.id)
        if state is not None and not state.ended:
            self._end(sim, task, "cancelled", end_reason)

    def _end(self, sim: Any, task: Any, outcome: str, end_reason: str | None) -> None:
        state = self._instructions.get(task.id)
        if state is None or state.ended:
            return
        state.ended = True
        worked = max(0.0, float(getattr(task, "work_elapsed", 0.0) or 0.0))
        end_sim = r3(sim.sim_time)
        started = None
        if worked > 0.0:
            started = r3(min(end_sim, max(state.issued_sim, end_sim - worked)))
        self._event(
            "instruction_event", sim, actor=state.actor,
            instruction_id=state.id, started_sim_seconds=started, worked_seconds=r3(worked),
            outcome=outcome, end_reason=end_reason, history=state.history,
        )
        del self._instructions[task.id]

    # ---- items and world -----------------------------------------------------------------------

    def _item(self, sim: Any, kind: str, item: str, qty: int, *, instruction: _Instruction | None,
              purpose: str | None = None, from_kind: str | None = None, from_id: str | None = None,
              to_kind: str | None = None, to_id: str | None = None) -> None:
        if qty <= 0:
            return
        self._event(
            "item_event", sim, actor=instruction.actor if instruction is not None else (None, None),
            instruction_id=instruction.id if instruction is not None else None,
            item=str(item), quantity=int(qty), kind=kind, purpose=purpose,
            from_kind=from_kind, from_id=from_id, to_kind=to_kind, to_id=to_id,
        )

    def items_gathered(self, sim: Any, task: Any, item: str, qty: int) -> None:
        payload = task.payload or {}
        source = payload.get("objectId") or payload.get("targetKey") or f"{task.tx},{task.ty}"
        self._item(sim, "gathered", item, qty, instruction=self._instructions.get(task.id),
                   from_kind="world", from_id=str(source), to_kind="robot", to_id="robot")

    def items_consumed(self, sim: Any, cost: dict[str, int]) -> None:
        state = self._active(sim)
        task = getattr(sim, "active_task", None)
        purpose = "construction" if task is not None and task.type in ("construct", "place") else "crafting"
        if state is not None:
            state.consumed = True
        for item, qty in sorted(cost.items()):
            self._item(sim, "consumed", item, int(qty), instruction=state, purpose=purpose,
                       from_kind="robot", from_id="robot")

    def items_manufactured(self, sim: Any, item: str, qty: int, to_kind: str, to_id: str) -> None:
        self._item(sim, "manufactured", item, qty, instruction=self._active(sim),
                   to_kind=_INVENTORY_KIND.get(to_kind, to_kind), to_id=str(to_id))

    def items_moved(self, sim: Any, item: str, qty: int, src_kind: str, src_id: str,
                    dst_kind: str, dst_id: str) -> None:
        src, dst = _INVENTORY_KIND.get(src_kind, src_kind), _INVENTORY_KIND.get(dst_kind, dst_kind)
        kind = "collected" if src == "pile" else "dropped" if dst == "pile" else "transferred"
        self._event(
            "item_event", sim, instruction_id=None, item=str(item), quantity=int(qty), kind=kind,
            purpose=None, from_kind=src, from_id=str(src_id), to_kind=dst, to_id=str(dst_id),
        )

    def world_changed(self, sim: Any, task: Any, change: str, object_kind: str, object_id: str | None,
                      from_tile: tuple[int, int] | None, to_tile: tuple[int, int] | None) -> None:
        state = self._instructions.get(task.id) if task is not None else None
        if state is not None:
            state.world_changed = True
        self._event(
            "world_change", sim, actor=state.actor if state is not None else (None, None),
            instruction_id=state.id if state is not None else None,
            change=change, object_kind=str(object_kind), object_id=object_id,
            from_x=from_tile[0] if from_tile else None, from_y=from_tile[1] if from_tile else None,
            to_x=to_tile[0] if to_tile else None, to_y=to_tile[1] if to_tile else None,
        )

    def gameplay(self, sim: Any, kind: str, payload: dict[str, Any] | None = None) -> None:
        """Low-volume player events: animal_called, history_cleared, container_configured, ..."""
        if self.started:
            self._event("gameplay_event", sim, kind=kind, payload=payload or {})

    # ---- per-step: metrics and robot positions ---------------------------------------------------

    def stepped(self, sim: Any, dt: float) -> None:
        if not self.started or self._bucket is None:
            return
        robot = sim.robot
        x, y = robot.x / TILE_SIZE, robot.y / TILE_SIZE
        last = self._last_xy or (x, y)
        distance = math.hypot(x - last[0], y - last[1])
        self._last_xy = (x, y)

        task = sim.active_task
        state_metric = {"walk": "robot.seconds.moving", "work": "robot.seconds.working"}.get(robot.state, "robot.seconds.idle")
        work_metric = _WORK_METRIC.get(task.type) if task is not None and robot.state == "work" else None
        self._accrue(sim.sim_time, dt, {
            "sim.seconds": dt, state_metric: dt, "robot.distance_tiles": distance,
            **({work_metric: dt} if work_metric else {}),
        })
        self._track_position(sim, x, y)

    def _accrue(self, t1: float, dt: float, amounts: dict[str, float]) -> None:
        bucket = self._bucket
        assert bucket is not None
        now = self.clock()
        t0 = t1 - dt
        if utc_hour(now) != bucket.hour_start:
            self._close_bucket(t0, utc_hour(now))
            bucket = self._bucket
        boundary = (math.floor(bucket.sim_from / 3600.0) + 1) * 3600.0
        if t1 > boundary and dt > 0:
            share = max(0.0, min(1.0, (boundary - t0) / dt))
            for metric, amount in amounts.items():
                bucket.add(metric, amount * share)
            self._close_bucket(boundary, bucket.hour_start)
            for metric, amount in amounts.items():
                self._bucket.add(metric, amount * (1.0 - share))
        else:
            for metric, amount in amounts.items():
                bucket.add(metric, amount)
        self._bucket.sim_to = r3(t1)

    def _close_bucket(self, at_sim: float, next_hour: float) -> None:
        bucket = self._bucket
        assert bucket is not None
        bucket.sim_to = r3(at_sim)
        self._flush_bucket()
        start = r3(at_sim) if bucket.sim_to > bucket.sim_from else bucket.sim_from
        self._bucket = _Bucket(sim_from=start, hour_start=next_hour, sim_to=start)

    def _flush_bucket(self) -> None:
        bucket = self._bucket
        if bucket is None or bucket.sim_to <= bucket.sim_from or not bucket.values:
            return
        self.submit({
            "op": "metrics", "timeline_id": self.timeline_id, "api_run_id": self.api_run_id,
            "hour_start": iso(bucket.hour_start), "sim_seconds_from": bucket.sim_from,
            "sim_seconds_to": bucket.sim_to, "values": {k: round(v, 6) for k, v in bucket.values.items()},
        })

    def _position(self, sim: Any, kind: str, x: float, y: float) -> None:
        task = sim.active_task
        state = self._instructions.get(task.id) if task is not None else None
        activity = {"walk": "moving", "work": "working"}.get(sim.robot.state, "idle")
        self._event(
            "robot_position", sim, actor=state.actor if state is not None else (None, None),
            x=round(x, 4), y=round(y, 4), kind=kind, activity=activity,
            task_id=task.id if task is not None else None, task_type=task.type if task is not None else None,
        )
        self._stored_xy = (x, y)

    def _track_position(self, sim: Any, x: float, y: float) -> None:
        waypoints = sim.robot.waypoints
        count = len(waypoints)
        prev_count, prev_first, prev_second = self._path
        if count < prev_count and prev_first is not None:
            # LuxBot reached prev_first. Record it when the path turns there or ends.
            px, py = prev_first[0] / TILE_SIZE, prev_first[1] / TILE_SIZE
            origin = self._segment_from or (px, py)
            incoming = (_sign(px - origin[0]), _sign(py - origin[1]))
            nxt = waypoints[0] if waypoints else None
            outgoing = (_sign(nxt[0] / TILE_SIZE - px), _sign(nxt[1] / TILE_SIZE - py)) if nxt else None
            if outgoing is None or outgoing != incoming:
                if sim.sim_time - self._last_waypoint_sim >= WAYPOINT_MIN_GAP_S:
                    self._position(sim, "waypoint", px, py)
                    self._last_waypoint_sim = sim.sim_time
                self._segment_from = (px, py)
        elif count > prev_count or (count and waypoints[0] != prev_first and count == prev_count):
            self._segment_from = (x, y)  # a new path starts here
        self._path = (count, waypoints[0] if count else None, waypoints[1] if count > 1 else None)

        if sim.sim_time - self._last_sample_sim >= POSITION_SAMPLE_S:
            self._last_sample_sim = sim.sim_time
            sx, sy = self._stored_xy or (x, y)
            if math.hypot(x - sx, y - sy) > POSITION_MIN_MOVE:
                self._position(sim, "sample", x, y)


def _sign(v: float) -> int:
    return 0 if abs(v) < 1e-6 else (1 if v > 0 else -1)


def _counts(inventory: Any) -> dict[str, int]:
    totals: dict[str, int] = {}
    for slot in inventory.slots:
        if slot is not None:
            totals[slot.item] = totals.get(slot.item, 0) + int(slot.qty)
    return totals
