"""Wiring between the API (backend.main) and the statistics pipeline.

Every method here is safe to call from the game loop: it does a little bookkeeping, hands records
to the pipeline and returns. Any error is counted and swallowed, so statistics can never stop,
slow down or change gameplay. Without database settings the service is disabled and does nothing.
"""

from __future__ import annotations

import logging
import os
import socket
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .config import StatsConfig
from .engagement import SessionTracker
from .recorder import StatsRecorder, iso

log = logging.getLogger(__name__)

TICK_S = 1.0          # engagement accrual
FLUSH_S = 60.0        # session totals, engagement hours, period checkpoint, metrics, world sample


def game_version() -> str:
    for candidate in (Path(__file__).resolve().parents[2] / "VERSION", Path("VERSION")):
        try:
            return candidate.read_text(encoding="utf-8").strip() or "unknown"
        except OSError:
            continue
    return "unknown"


class StatsService:
    def __init__(self, simulation: Any, env: Mapping[str, str] | None = None, *, clock=time.time) -> None:
        self.sim = simulation
        self.clock = clock
        self.errors = 0
        self.enabled = False
        self.pipeline: Any = None
        self.recorder: StatsRecorder | None = None
        self.tracker: SessionTracker | None = None
        self._actors: dict[Any, tuple[str, str]] = {}
        self._next_tick = 0.0
        self._next_flush = 0.0
        self._overrun_ms = 0.0
        self.config_error: str | None = None
        try:
            self.config = StatsConfig.from_env(os.environ if env is None else env)
        except Exception as error:  # noqa: BLE001 - a bad setting disables statistics, never the game
            self.config = None
            self.config_error = str(error)
            log.warning("statistics disabled: %s", error)
            return
        self.enabled = self.config.db is not None

    # ---- lifecycle ---------------------------------------------------------------------------

    def start(self) -> None:
        if not self.enabled:
            return
        try:
            from .writer import Pipeline

            env = os.environ
            version = game_version()
            self.recorder = StatsRecorder(
                lambda r: self.pipeline.submit(r), game_version=version, clock=self.clock,
                git_commit=(env.get("LUXGAME_GIT_COMMIT") or env.get("RAILWAY_GIT_COMMIT_SHA") or None),
                host=socket.gethostname()[:64],
            )
            self.pipeline = Pipeline(self.config, self.recorder.api_run_id, clock=self.clock)
            self.tracker = SessionTracker(
                self.pipeline.submit, api_run_id=self.recorder.api_run_id, world_id=self.recorder.world_id,
                timeline_id=self.recorder.timeline_id, game_version=version,
            )
            self.recorder.start(self.sim)
            self.pipeline.start()
            self.sim.observer = self.recorder
            now = self.clock()
            self._next_tick, self._next_flush = now + TICK_S, now + FLUSH_S
        except Exception:  # noqa: BLE001
            log.exception("statistics could not start; the game runs without them")
            self.enabled = False
            self.sim.observer = None

    def stop(self) -> None:
        if not self.enabled:
            return
        self.sim.observer = None
        try:
            now = self.clock()
            if self.tracker is not None:
                self.tracker.shutdown(now)
            if self.recorder is not None:
                self.recorder.shutdown(self.sim)
        except Exception:  # noqa: BLE001
            self.errors += 1
            log.exception("statistics shutdown")
        try:
            if self.pipeline is not None:
                self.pipeline.stop(timeout=2.0)
        except Exception:  # noqa: BLE001
            log.exception("statistics pipeline stop")

    # ---- game loop ---------------------------------------------------------------------------

    def on_tick(self, loop_elapsed_s: float, tick_dt: float, connected_clients: int) -> None:
        """Called once per simulation loop iteration, after the step."""
        if not self.enabled:
            return
        try:
            self._overrun_ms = max(self._overrun_ms, (loop_elapsed_s - tick_dt) * 1000.0)
            now = self.clock()
            if now >= self._next_tick:
                self._next_tick = now + TICK_S
                self.tracker.tick(now)
            if now >= self._next_flush:
                self._next_flush = now + FLUSH_S
                self.tracker.flush()
                self.recorder.checkpoint(self.sim)
                self._sample(now, connected_clients)
        except Exception:  # noqa: BLE001
            self.errors += 1

    def _sample(self, now: float, connected_clients: int) -> None:
        health = self.pipeline.health()
        queue = ([self.sim.active_task] if self.sim.active_task is not None else []) + list(self.sim.pending_tasks)
        _tabs, players = self.tracker.counts()
        self.pipeline.submit({
            "op": "world_sample", "timeline_id": self.recorder.timeline_id, "api_run_id": self.recorder.api_run_id,
            "sampled_at": iso(now), "connected_clients": min(connected_clients, 32767),
            "connected_players": min(players, 32767), "queue_length": min(len(queue), 32767),
            "queue_seconds": float(self.sim.get_used_capacity_seconds()),
            "tick_overrun_ms": round(max(0.0, self._overrun_ms), 3), "pending_events": health["pendingInMemory"],
            "spool_bytes": health["spoolBytes"], "spool_capacity_bytes": health["spoolCapacityBytes"],
            "oldest_pending_age_s": health["oldestPendingAgeSeconds"],
            "last_db_write_at": health["lastDatabaseWriteAt"], "dropped_events_total": health["droppedEvents"],
            "integrity_status": health["status"],
        })
        self._overrun_ms = 0.0

    # ---- WebSocket side ----------------------------------------------------------------------

    @contextmanager
    def acting(self, key: Any) -> Iterator[None]:
        """Attribute what the next simulation call does to this connection's player."""
        recorder = self.recorder if self.enabled else None
        if recorder is not None:
            recorder.actor = self._actors.get(key, (None, None))
        try:
            yield
        finally:
            if recorder is not None:
                recorder.actor = (None, None)

    def client_message(self, key: Any, msg_type: str, msg: dict[str, Any]) -> bool:
        """Handles client:hello and client:heartbeat; returns True when the message was one of them.
        Any other message is a game command, which counts as input."""
        if msg_type in ("client:hello", "client:heartbeat"):
            if self.enabled:
                try:
                    now = self.clock()
                    if msg_type == "client:hello":
                        actor = self.tracker.hello(key, msg, now)
                        if actor is not None:
                            self._actors[key] = actor
                    else:
                        self.tracker.heartbeat(key, msg, now)
                except Exception:  # noqa: BLE001
                    self.errors += 1
            return True
        if self.enabled and msg_type != "ping":
            try:
                self.tracker.interaction(key, self.clock())
            except Exception:  # noqa: BLE001
                self.errors += 1
        return False

    def disconnected(self, key: Any, close_code: int | None = None) -> None:
        self._actors.pop(key, None)
        if not self.enabled:
            return
        try:
            self.tracker.disconnect(key, self.clock(), close_code)
        except Exception:  # noqa: BLE001
            self.errors += 1

    def gameplay(self, kind: str, payload: dict[str, Any] | None = None) -> None:
        if not self.enabled:
            return
        try:
            self.recorder.gameplay(self.sim, kind, payload)
        except Exception:  # noqa: BLE001
            self.errors += 1

    # ---- health ------------------------------------------------------------------------------

    def health(self) -> dict[str, Any]:
        if not self.enabled:
            body: dict[str, Any] = {"status": "disabled"}
            if self.config_error:
                body["error"] = self.config_error
            return body
        try:
            body = self.pipeline.health()
            body["errors"] = self.errors + (self.recorder.failures if self.recorder else 0)
            body["timelineId"] = self.recorder.timeline_id if self.recorder else None
            return body
        except Exception:  # noqa: BLE001
            return {"status": "degraded", "error": "health unavailable"}
