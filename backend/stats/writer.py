"""The statistics pipeline: memory buffer, durable disk spool, PostgreSQL, with replay.

    simulation --submit--> memory buffer --spooler thread--> disk spool --writer thread--> PostgreSQL

``submit`` never blocks and never raises. The spooler moves records to disk every 250 ms; the
writer replays sealed segments into PostgreSQL in order and deletes each one only after it
committed. When PostgreSQL is down or its schema is not current, records wait on disk. When the
memory buffer is full (the spool is full or unavailable), new records are dropped and the loss is
counted in a recording gap; once records are kept again the gap closes by itself.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import deque
from typing import Any

import psycopg2
import psycopg2.extras

from . import aggregate, schema, sink
from .config import StatsConfig
from .recorder import iso
from .spool import GapLog, Spool

log = logging.getLogger(__name__)

BATCH = 500
REJECTED_MAX_BYTES = 10 * 1024 * 1024
SCHEMA_RECHECK_S = 30.0
OPTIONAL_OPS = {"world_sample"}
# A lost parent makes these lose their reference, or be lost too when the reference is required.
_NEEDS_INSTRUCTION = {"instruction_event"}
_NEEDS_SESSION = {"connection_open", "session_hours", "session_update"}
_NEEDS_PLAYER = {"identity", "login", "session_open"}


class DatabaseDown(Exception):
    pass


class Pipeline:
    def __init__(self, config: StatsConfig, api_run_id: str, *, clock=time.time) -> None:
        self.config = config
        self.api_run_id = api_run_id
        self.clock = clock
        self._lock = threading.Lock()
        self._memory: deque[tuple[float, dict[str, Any]]] = deque()
        self._shedding = False
        self._stop = threading.Event()
        self._wake = threading.Event()
        self.spool = Spool(config.spool_dir, config.spool_capacity_bytes, api_run_id)
        self.gaps = GapLog(config.spool_dir / "gaps.json", api_run_id)
        self._lost_instructions: set[str] = set()
        self._lost_sessions: set[str] = set()
        self._lost_players: set[str] = set()
        self.dropped_optional = 0
        self.rejected = 0
        self.submit_errors = 0
        self.db_state = "starting"       # connected | unreachable | migration_pending | starting
        self.migrations_pending: tuple[str, ...] = ()
        self.last_db_write: float | None = None
        self.last_aggregate: float | None = None
        self.last_retention: float | None = None
        self._manager: Any = None
        self._recovered = False
        self._threads: list[threading.Thread] = []

    # ---- the simulation side -----------------------------------------------------------------

    def submit(self, record: dict[str, Any]) -> None:
        try:
            self._submit(record)
        except Exception:  # noqa: BLE001 - never let statistics reach gameplay
            self.submit_errors += 1

    def _submit(self, record: dict[str, Any]) -> None:
        op = record.get("op")
        if self._unlink_lost(record):
            self._lose(record)
            return
        limit = self.config.memory_limit
        with self._lock:
            size = len(self._memory)
            if op in OPTIONAL_OPS:
                if size >= limit // 2:
                    self.dropped_optional += 1
                    return
                self._memory.append((time.monotonic(), record))
                return
            if self._shedding and size < int(limit * 0.9):
                self._shedding = False
            if size >= limit:
                self._shedding = True
            keep = not self._shedding
            if keep:
                self._memory.append((time.monotonic(), record))
        if keep:
            if self.gaps.open_count:
                self.gaps.recovered(iso(self.clock()))
        else:
            self._lose(record)

    def _unlink_lost(self, record: dict[str, Any]) -> bool:
        """Clear references to lost rows; True when the record cannot be kept without them."""
        op = record.get("op")
        if not (self._lost_instructions or self._lost_sessions or self._lost_players):
            return False
        if record.get("instruction_id") in self._lost_instructions:
            if op in _NEEDS_INSTRUCTION:
                return True
            record["instruction_id"] = None
        session = record.get("session_id") if op not in ("session_update",) else record.get("id")
        if op in _NEEDS_SESSION and session in self._lost_sessions:
            return True
        if op in _NEEDS_PLAYER and record.get("player_id") in self._lost_players:
            return True
        if record.get("session_id") in self._lost_sessions:
            record["session_id"] = None
        if record.get("player_id") in self._lost_players:
            record["player_id"] = None
            record["session_id"] = None
        return False

    def _lose(self, record: dict[str, Any]) -> None:
        op = record.get("op")
        if op == "instruction":
            self._lost_instructions.add(record["id"])
        elif op == "session_open":
            self._lost_sessions.add(record["id"])
        elif op == "player":
            self._lost_players.add(record["id"])
        reason = "spool_unavailable" if not self.spool.available else "spool_full" if self.spool.full else "other"
        self.gaps.lost(record, reason, iso(self.clock()))

    # ---- lifecycle ---------------------------------------------------------------------------

    def start(self) -> None:
        for target, name in ((self._spooler, "stats-spooler"), (self._writer, "stats-writer")):
            thread = threading.Thread(target=target, name=name, daemon=True)
            thread.start()
            self._threads.append(thread)

    def stop(self, timeout: float = 2.0) -> None:
        """Move everything in memory to the spool, then give the writer a moment to catch up."""
        deadline = time.monotonic() + timeout
        self._drain_memory_to_spool()
        self.spool.close()
        self.gaps.save(force=True)
        while time.monotonic() < deadline and self.db_state == "connected" and self.spool.sealed():
            time.sleep(0.05)
        self._stop.set()
        self._wake.set()
        for thread in self._threads:
            thread.join(timeout=max(0.0, deadline - time.monotonic()) + 0.2)
        self._close_db()

    # ---- spooler thread ----------------------------------------------------------------------

    def _spooler(self) -> None:
        last_reopen = 0.0
        while not self._stop.is_set():
            self._stop.wait(0.25)
            try:
                if not self.spool.available and time.monotonic() - last_reopen > 5.0:
                    last_reopen = time.monotonic()
                    self.spool.open()
                self._drain_memory_to_spool()
                self.spool.seal_if_due()
                self.gaps.save()
            except Exception:  # noqa: BLE001
                log.exception("statistics spooler")

    def _drain_memory_to_spool(self) -> None:
        if not self.spool.available:
            return
        with self._lock:
            batch = [self._memory.popleft() for _ in range(min(len(self._memory), 5000))]
        if not batch:
            return
        written = self.spool.append([r for _, r in batch])
        if written < len(batch):
            with self._lock:
                self._memory.extendleft(reversed(batch[written:]))

    # ---- writer thread -----------------------------------------------------------------------

    def _writer(self) -> None:
        backoff = 1.0
        while not self._stop.is_set():
            try:
                if self._manager is None:
                    self._connect()
                if self.db_state != "connected":
                    self._stop.wait(SCHEMA_RECHECK_S)
                    self._manager_check_schema()
                    continue
                did = self._drain_once()
                self._sync_gaps()
                self._maintain()
                backoff = 1.0
                if not did:
                    self._wake.wait(0.5)
                    self._wake.clear()
            except DatabaseDown:
                self._close_db()
                self.db_state = "unreachable"
                self._stop.wait(backoff)
                backoff = min(60.0, backoff * 2)
            except Exception:  # noqa: BLE001
                log.exception("statistics writer")
                self._close_db()
                self.db_state = "unreachable"
                self._stop.wait(backoff)
                backoff = min(60.0, backoff * 2)

    def _connect(self) -> None:
        assert self.config.db is not None
        manager = self.config.db.manager()
        manager.client.max_retries = 0
        if not manager.connect():
            raise DatabaseDown()
        self._manager = manager
        self._manager_check_schema()

    def _manager_check_schema(self) -> None:
        if self._manager is None:
            return
        try:
            status = schema.status(self._manager)
            if not status.is_current and self.config.auto_migrate:
                schema.migrate(self._manager)
                status = schema.status(self._manager)
        except Exception as error:  # noqa: BLE001
            raise DatabaseDown() from error
        self.migrations_pending = tuple(status.pending)
        self.db_state = "connected" if status.is_current else "migration_pending"

    def _conn(self) -> Any:
        conn = self._manager.client.conn if self._manager is not None else None
        if conn is None or conn.closed:
            raise DatabaseDown()
        return conn

    def _close_db(self) -> None:
        if self._manager is not None:
            try:
                self._manager.close()
            except Exception:  # noqa: BLE001
                pass
        self._manager = None

    def _drain_once(self) -> bool:
        segments = self.spool.sealed()
        if segments:
            path = segments[0]
            if not self._recovered and self.api_run_id in path.name:
                self._recover()
            records, bad = Spool.read(path)
            self.rejected += bad
            self._write(records)
            self.spool.remove(path)
            return True
        if not self._recovered and self.spool.available:
            return False
        if not self.spool.available:
            with self._lock:
                batch = [self._memory.popleft() for _ in range(min(len(self._memory), BATCH))]
            if not batch:
                return False
            if not self._recovered:
                self._recover()
            try:
                self._write([r for _, r in batch])
            except BaseException:
                with self._lock:
                    self._memory.extendleft(reversed(batch))
                raise
            return True
        return False

    def _recover(self) -> None:
        """Close runs, periods and sessions left open by a process that stopped uncleanly."""
        conn = self._conn()
        try:
            with conn.cursor() as cur:
                cur.execute(sink.RECOVER_CRASHED_RUNS, {"current": self.api_run_id})
            conn.commit()
        except (psycopg2.OperationalError, psycopg2.InterfaceError) as error:
            raise DatabaseDown() from error
        except psycopg2.Error:
            conn.rollback()
            log.exception("statistics crash recovery")
        self._recovered = True

    def _write(self, records: list[dict[str, Any]]) -> None:
        conn = self._conn()
        for start in range(0, len(records), BATCH):
            chunk = records[start:start + BATCH]
            try:
                with conn.cursor() as cur:
                    for record in chunk:
                        sink.write(cur, record)
                conn.commit()
            except (psycopg2.OperationalError, psycopg2.InterfaceError) as error:
                raise DatabaseDown() from error
            except (psycopg2.Error, ValueError, KeyError, TypeError):
                conn.rollback()
                self._write_one_by_one(conn, chunk)
            self.last_db_write = self.clock()

    def _write_one_by_one(self, conn: Any, chunk: list[dict[str, Any]]) -> None:
        """Keep every good record of a batch; set aside the ones PostgreSQL refuses."""
        try:
            with conn.cursor() as cur:
                for record in chunk:
                    cur.execute("SAVEPOINT stats_record")
                    try:
                        sink.write(cur, record)
                        cur.execute("RELEASE SAVEPOINT stats_record")
                    except (psycopg2.OperationalError, psycopg2.InterfaceError):
                        raise
                    except (psycopg2.Error, ValueError, KeyError, TypeError) as error:
                        cur.execute("ROLLBACK TO SAVEPOINT stats_record")
                        self._reject(record, error)
            conn.commit()
        except (psycopg2.OperationalError, psycopg2.InterfaceError) as error:
            raise DatabaseDown() from error

    def _reject(self, record: dict[str, Any], error: Exception) -> None:
        self.rejected += 1
        path = self.config.spool_dir / "rejected.jsonl"
        code = getattr(error, "pgcode", None) or error.__class__.__name__
        log.warning("statistics record refused: %s %s", record.get("op"), code)
        try:
            if path.exists() and path.stat().st_size > REJECTED_MAX_BYTES:
                return
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(json.dumps({"error": code, "record": record}, default=str) + "\n")
        except OSError:
            pass

    def _sync_gaps(self) -> None:
        pending = self.gaps.unsynced()
        if not pending:
            return
        conn = self._conn()
        for row, version in pending:
            params = dict(row)
            params["dropped"] = psycopg2.extras.Json(params["dropped"])
            try:
                with conn.cursor() as cur:
                    cur.execute(sink.GAP_UPSERT, params)
                conn.commit()
                self.gaps.mark_synced(row["id"], version)
            except (psycopg2.OperationalError, psycopg2.InterfaceError) as error:
                raise DatabaseDown() from error
            except psycopg2.Error:
                conn.rollback()  # its run or timeline is not written yet; try again later

    def _maintain(self) -> None:
        """Rebuild derived statistics for dirty buckets; apply retention once a day."""
        now = time.monotonic()
        if self.spool.sealed():
            return  # catch up on the backlog first
        if self.last_aggregate is None or now - self.last_aggregate >= self.config.aggregate_interval_s:
            self.last_aggregate = now
            conn = self._conn()
            try:
                aggregate.rebuild(conn)
            except (psycopg2.OperationalError, psycopg2.InterfaceError) as error:
                raise DatabaseDown() from error
            except psycopg2.Error:
                conn.rollback()
                log.exception("statistics aggregation")
            if self.last_retention is None or now - self.last_retention >= 86400.0:
                self.last_retention = now
                try:
                    with conn.cursor() as cur:
                        cur.execute("SELECT luxgame.apply_retention(now())")
                    conn.commit()
                except (psycopg2.OperationalError, psycopg2.InterfaceError) as error:
                    raise DatabaseDown() from error
                except psycopg2.Error:
                    conn.rollback()
                    log.exception("statistics retention")

    def aggregate_now(self) -> None:
        """Ask the writer to rebuild derived statistics on its next pass (used by tests)."""
        self.last_aggregate = None
        self._wake.set()

    # ---- health ------------------------------------------------------------------------------

    def status(self) -> str:
        backlog = len(self.spool.sealed())
        if self.gaps.open_count or self.spool.full or (not self.spool.available and self.db_state != "connected"):
            return "degraded"
        if self.db_state != "connected" or backlog > 2:
            return "spooling"
        with self._lock:
            waiting = len(self._memory)
        if not self.spool.available or waiting > 1000:
            return "buffering"
        return "ok"

    def oldest_pending_age(self) -> float | None:
        segments = self.spool.sealed()
        if segments:
            try:
                return max(0.0, time.time() - int(segments[0].name.split("-")[1]) / 1e9)
            except (IndexError, ValueError):
                return None
        with self._lock:
            if self._memory:
                return max(0.0, time.monotonic() - self._memory[0][0])
        return None

    def health(self) -> dict[str, Any]:
        with self._lock:
            waiting = len(self._memory)
        age = self.oldest_pending_age()
        return {
            "status": self.status(),
            "database": self.db_state,
            "migrationsPending": list(self.migrations_pending),
            "pendingInMemory": waiting,
            "spool": "available" if self.spool.available else f"unavailable ({self.spool.error})",
            "spoolBytes": self.spool.bytes,
            "spoolCapacityBytes": self.spool.capacity_bytes,
            "spoolSegments": len(self.spool.sealed()),
            "oldestPendingAgeSeconds": round(age, 1) if age is not None else None,
            "lastDatabaseWriteAt": iso(self.last_db_write) if self.last_db_write else None,
            "droppedEvents": self.gaps.dropped_total(),
            "droppedSamples": self.dropped_optional,
            "openGaps": self.gaps.open_count,
            "rejectedRecords": self.rejected,
        }

