"""The durable disk spool and the reserved gap log.

Records are appended as JSON lines to the open segment ``seg-<ns>-<run>.open``. A segment is
sealed (fsynced and renamed to ``.jsonl``) after a second or a megabyte; the writer replays
sealed segments into PostgreSQL in name order and deletes each one only after its transaction
committed. Segments left open by a stopped process are sealed at start, so nothing is lost.

The spool never grows past its capacity. ``gaps.json`` lives beside it, outside that capacity,
so a gap can always be recorded even when the spool itself is full.
"""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any

from .ids import uuid7

SEGMENT_MAX_BYTES = 1024 * 1024
SEGMENT_MAX_AGE_S = 1.0


class Spool:
    def __init__(self, directory: Path, capacity_bytes: int, run_id: str) -> None:
        self.directory = directory
        self.capacity_bytes = capacity_bytes
        self.run_id = run_id
        self.lock = threading.Lock()
        self.available = False
        self.error: str | None = None
        self.bytes = 0
        self.rejecting = False   # the last append hit the capacity; cleared when space is freed
        self._open_path: Path | None = None
        self._open_file: Any = None
        self._open_since = 0.0
        self._open_bytes = 0
        self.open()

    # ---- state -------------------------------------------------------------------------------

    def open(self) -> bool:
        """Create the directory, seal leftovers from a stopped process and count the backlog."""
        with self.lock:
            try:
                self.directory.mkdir(parents=True, exist_ok=True)
                probe = self.directory / ".probe"
                probe.write_text("ok", encoding="utf-8")
                probe.unlink()
                for leftover in self.directory.glob("seg-*.open"):
                    leftover.replace(leftover.with_suffix(".jsonl"))
                self.bytes = sum(p.stat().st_size for p in self.directory.glob("seg-*.jsonl"))
                self.available, self.error = True, None
            except OSError as error:
                self.available, self.error = False, error.__class__.__name__
        return self.available

    @property
    def full(self) -> bool:
        return self.rejecting or self.bytes >= self.capacity_bytes

    def sealed(self) -> list[Path]:
        try:
            return sorted(self.directory.glob("seg-*.jsonl"))
        except OSError:
            return []

    # ---- writing -----------------------------------------------------------------------------

    def append(self, records: list[dict[str, Any]]) -> int:
        """Append records; returns how many were written (0 when full or failing)."""
        if not records:
            return 0
        lines = [json.dumps(r, separators=(",", ":"), default=str) + "\n" for r in records]
        data = "".join(lines).encode("utf-8")
        with self.lock:
            if self.rejecting:
                return 0
            if not self.available or self.bytes + len(data) > self.capacity_bytes:
                self.rejecting = self.available
                # Write as many whole records as still fit.
                room = self.capacity_bytes - self.bytes
                if not self.available or room <= 0:
                    return 0
                fit, size = 0, 0
                for line in lines:
                    n = len(line.encode("utf-8"))
                    if size + n > room:
                        break
                    fit, size = fit + 1, size + n
                if fit == 0:
                    return 0
                lines, data = lines[:fit], "".join(lines[:fit]).encode("utf-8")
            try:
                if self._open_file is None:
                    name = f"seg-{time.time_ns():020d}-{self.run_id}.open"
                    self._open_path = self.directory / name
                    self._open_file = open(self._open_path, "ab")
                    self._open_since = time.monotonic()
                    self._open_bytes = 0
                self._open_file.write(data)
                self._open_file.flush()
            except OSError as error:
                self.available, self.error = False, error.__class__.__name__
                self._close_quietly()
                return 0
            self.bytes += len(data)
            self._open_bytes += len(data)
            return len(lines)

    def seal_if_due(self, force: bool = False) -> None:
        with self.lock:
            if self._open_file is None:
                return
            due = (self._open_bytes >= SEGMENT_MAX_BYTES
                   or time.monotonic() - self._open_since >= SEGMENT_MAX_AGE_S)
            if not (force or due):
                return
            try:
                self._open_file.flush()
                os.fsync(self._open_file.fileno())
                self._open_file.close()
                assert self._open_path is not None
                self._open_path.replace(self._open_path.with_suffix(".jsonl"))
            except OSError as error:
                self.available, self.error = False, error.__class__.__name__
            finally:
                self._open_file = None
                self._open_path = None

    def _close_quietly(self) -> None:
        try:
            if self._open_file is not None:
                self._open_file.close()
        except OSError:
            pass
        self._open_file = None
        self._open_path = None

    # ---- reading -----------------------------------------------------------------------------

    @staticmethod
    def read(path: Path) -> tuple[list[dict[str, Any]], int]:
        """The records of a sealed segment, and how many lines were unreadable (a torn write)."""
        records, bad = [], 0
        with open(path, "rb") as handle:
            for line in handle:
                try:
                    records.append(json.loads(line))
                except ValueError:
                    bad += 1
        return records, bad

    def remove(self, path: Path) -> None:
        with self.lock:
            try:
                size = path.stat().st_size
                path.unlink()
                self.bytes = max(0, self.bytes - size)
                self.rejecting = False
            except FileNotFoundError:
                pass

    def close(self) -> None:
        self.seal_if_due(force=True)


class GapLog:
    """Open and closed recording gaps, kept in a small reserved file until PostgreSQL has them."""

    def __init__(self, path: Path, api_run_id: str) -> None:
        self.path = path
        self.api_run_id = api_run_id
        self.lock = threading.Lock()
        self.gaps: dict[str, dict[str, Any]] = {}      # by gap id
        self._open: dict[str | None, str] = {}          # timeline id -> open gap id
        self.version = 0
        self.saved_version = 0
        self.synced: dict[str, int] = {}                # gap id -> version written to PostgreSQL
        self._last_save = 0.0
        self._load()

    def _load(self) -> None:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for gap in data.get("gaps", []):
            if gap.get("gap_end") is None and gap.get("api_run_id") != self.api_run_id:
                # Left open by a process that stopped: it ended when that process did.
                gap["gap_end"] = gap.get("last_lost_at") or gap["gap_start"]
            if gap.get("first_lost_seq") is not None:
                gap["last_lost_seq"] = gap.get("lost_seq_max")
            gap["v"] = gap.get("v", 0) + 1
            self.gaps[gap["id"]] = gap
        self.version = 1

    def lost(self, record: dict[str, Any], reason: str, now_iso: str) -> None:
        timeline = record.get("timeline_id")
        with self.lock:
            gid = self._open.get(timeline)
            gap = self.gaps.get(gid) if gid else None
            if gap is None:
                gid = uuid7()
                gap = {"id": gid, "api_run_id": self.api_run_id, "world_id": record.get("world_id") if timeline else None,
                       "timeline_id": timeline, "gap_start": now_iso, "gap_end": None, "first_lost_seq": None,
                       "last_lost_seq": None, "reason": reason, "dropped": {}, "counts_exact": True, "v": 0}
                self.gaps[gid] = gap
                self._open[timeline] = gid
            op = record.get("op", "unknown")
            gap["dropped"][op] = gap["dropped"].get(op, 0) + 1
            gap["last_lost_at"] = now_iso
            seq = record.get("seq")
            if isinstance(seq, int):
                gap["first_lost_seq"] = seq if gap["first_lost_seq"] is None else min(gap["first_lost_seq"], seq)
                gap["lost_seq_max"] = max(gap.get("lost_seq_max") or seq, seq)
            gap["v"] += 1
            self.version += 1

    def recovered(self, now_iso: str) -> bool:
        """Records are being kept again: close every open gap."""
        with self.lock:
            if not self._open:
                return False
            for gid in self._open.values():
                gap = self.gaps[gid]
                gap["gap_end"] = now_iso
                if gap["first_lost_seq"] is not None:
                    gap["last_lost_seq"] = gap.get("lost_seq_max")
                gap["v"] += 1
            self._open.clear()
            self.version += 1
            return True

    @property
    def open_count(self) -> int:
        return len(self._open)

    def dropped_total(self) -> int:
        with self.lock:
            return sum(sum(g["dropped"].values()) for g in self.gaps.values())

    def save(self, force: bool = False) -> None:
        """Write the reserved file (at most every 2 s unless forced). Failure keeps it in memory."""
        if self.version == self.saved_version or (not force and time.monotonic() - self._last_save < 2.0):
            return
        with self.lock:
            version = self.version
            data = json.dumps({"gaps": list(self.gaps.values())}, default=str)
        tmp = self.path.with_suffix(".tmp")
        try:
            tmp.write_text(data, encoding="utf-8")
            tmp.replace(self.path)
            self.saved_version = version
        except OSError:
            pass
        self._last_save = time.monotonic()

    def unsynced(self) -> list[tuple[dict[str, Any], int]]:
        with self.lock:
            return [(self._row(g), g["v"]) for g in self.gaps.values() if self.synced.get(g["id"]) != g["v"]]

    def mark_synced(self, gid: str, version: int) -> None:
        with self.lock:
            self.synced[gid] = version
            gap = self.gaps.get(gid)
            # A closed gap that PostgreSQL holds no longer needs the reserved file.
            if gap is not None and gap["v"] == version and gap.get("gap_end") is not None:
                del self.gaps[gid]
                self.version += 1

    @staticmethod
    def _row(gap: dict[str, Any]) -> dict[str, Any]:
        row = {k: gap.get(k) for k in ("id", "api_run_id", "world_id", "timeline_id", "gap_start", "gap_end",
                                       "first_lost_seq", "last_lost_seq", "reason", "counts_exact")}
        row["dropped"] = dict(gap["dropped"])
        if row["first_lost_seq"] is not None and row["gap_end"] is None:
            row["last_lost_seq"] = None
        return row
