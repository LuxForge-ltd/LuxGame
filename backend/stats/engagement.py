"""Gameplay sessions, connections and engagement, from client heartbeats.

Each browser keeps a random id in localStorage (one anonymous player) and each tab a random id
in sessionStorage. A tab says hello when its WebSocket opens, then sends a heartbeat every 30 s,
whenever its visibility changes, and on the first input after a quiet spell.

A gameplay session belongs to one player and one world. It opens on the player's first
connection when none is open, continues through reconnects within 10 minutes, and ends 10
minutes after the last connection closed (ended_at = that last disconnect). At every moment the
player is in the highest state of any of their tabs, so several tabs never double-count:
  active            a tab is visible and had an input within the last 60 s
  visible_inactive  a tab is visible, no recent input
  background        connected, but no tab is visible
Time with no connection is never counted.
"""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .ids import browser_identity_id, browser_player_id, uuid7
from .recorder import iso

ACTIVE_WINDOW_S = 60.0
SESSION_IDLE_S = 600.0
PLATFORMS = ("desktop", "mobile", "tablet", "unknown")
_FAMILY = re.compile(r"^[a-z0-9_-]{1,32}$")
_STATES = ("active", "visible_inactive", "background")


def _uuid(value: Any) -> str | None:
    try:
        return str(uuid.UUID(str(value))) if isinstance(value, str) and len(value) <= 64 else None
    except ValueError:
        return None


@dataclass
class _Connection:
    id: str
    tab_id: str
    session: _Session
    connected_at: float
    visible: bool = True
    last_input: float | None = None

    def state(self, now: float) -> int:
        """0 active, 1 visible_inactive, 2 background."""
        if not self.visible:
            return 2
        if self.last_input is not None and now - self.last_input < ACTIVE_WINDOW_S:
            return 0
        return 1


@dataclass
class _Session:
    id: str
    player_id: str
    started_at: float
    platform: str
    last_seen: float
    accrued_to: float
    connections: set[str] = field(default_factory=set)
    connection_count: int = 0
    totals: list[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])
    hours: dict[float, list[float]] = field(default_factory=dict)
    dirty_hours: set[float] = field(default_factory=set)
    closed_at: float | None = None   # when the last connection closed


class SessionTracker:
    def __init__(self, submit: Callable[[dict[str, Any]], None], *, api_run_id: str, world_id: str,
                 timeline_id: str, game_version: str) -> None:
        self.submit = submit
        self.api_run_id = api_run_id
        self.world_id = world_id
        self.timeline_id = timeline_id
        self.game_version = game_version
        self._connections: dict[Any, _Connection] = {}
        self._sessions: dict[str, _Session] = {}      # open sessions by player id
        self._known_players: set[str] = set()

    # ---- connection events -------------------------------------------------------------------

    def hello(self, key: Any, msg: dict[str, Any], now: float) -> tuple[str, str] | None:
        """Returns the (session_id, player_id) actor for the connection, or None if not valid."""
        if key in self._connections:
            conn = self._connections[key]
            self._apply_heartbeat(conn, msg, now)
            return conn.session.id, conn.session.player_id
        browser_id, tab_id = _uuid(msg.get("browserId")), _uuid(msg.get("tabId"))
        if browser_id is None or tab_id is None:
            return None
        platform = msg.get("platform") if msg.get("platform") in PLATFORMS else "unknown"
        family = msg.get("clientFamily")
        family = family if isinstance(family, str) and _FAMILY.match(family) else None
        version = msg.get("clientVersion")
        version = version[:32] if isinstance(version, str) else None

        player_id = browser_player_id(browser_id)
        identity_id = browser_identity_id(browser_id)
        if player_id not in self._known_players:
            self._known_players.add(player_id)
            self.submit({"op": "player", "id": player_id, "kind": "anonymous", "created_at": iso(now)})
            self.submit({"op": "identity", "id": identity_id, "player_id": player_id, "provider": "browser",
                         "issuer": "luxgame:browser", "subject": browser_id, "created_at": iso(now),
                         "last_used_at": iso(now)})
        session = self._sessions.get(player_id)
        if session is None:
            session = _Session(id=uuid7(), player_id=player_id, started_at=now, platform=platform,
                               last_seen=now, accrued_to=now)
            self._sessions[player_id] = session
            self.submit({"op": "session_open", "id": session.id, "player_id": player_id,
                         "world_id": self.world_id, "started_at": iso(now), "game_version": self.game_version,
                         "platform": platform})
            self.submit({"op": "login", "id": uuid7(), "player_id": player_id, "identity_id": identity_id,
                         "occurred_at": iso(now), "method": "anonymous", "game_version": self.game_version,
                         "platform": platform, "client_family": family})
        else:
            self._accrue(session, now)
        session.closed_at = None
        conn = _Connection(id=uuid7(), tab_id=tab_id, session=session, connected_at=now)
        self._apply_heartbeat(conn, msg, now)
        self._connections[key] = conn
        session.connections.add(conn.id)
        session.connection_count += 1
        session.last_seen = now
        self.submit({"op": "connection_open", "id": conn.id, "session_id": session.id, "world_id": self.world_id,
                     "timeline_id": self.timeline_id, "api_run_id": self.api_run_id, "tab_id": tab_id,
                     "connected_at": iso(now), "client_version": version})
        return session.id, player_id

    def heartbeat(self, key: Any, msg: dict[str, Any], now: float) -> None:
        conn = self._connections.get(key)
        if conn is not None:
            self._accrue(conn.session, now)
            self._apply_heartbeat(conn, msg, now)

    def interaction(self, key: Any, now: float) -> None:
        """Any game command counts as input."""
        conn = self._connections.get(key)
        if conn is not None:
            self._accrue(conn.session, now)
            conn.last_input = now
            conn.visible = True
            conn.session.last_seen = now

    def disconnect(self, key: Any, now: float, close_code: int | None = None) -> None:
        conn = self._connections.get(key)
        if conn is None:
            return
        session = conn.session
        self._accrue(session, now)
        del self._connections[key]
        session.connections.discard(conn.id)
        session.last_seen = now
        if not session.connections:
            session.closed_at = now
        self.submit({"op": "connection_close", "id": conn.id, "disconnected_at": iso(now),
                     "close_code": close_code})

    @staticmethod
    def _apply_heartbeat(conn: _Connection, msg: dict[str, Any], now: float) -> None:
        if isinstance(msg.get("visible"), bool):
            conn.visible = msg["visible"]
        ago = msg.get("inputAgoMs")
        if isinstance(ago, (int, float)) and not isinstance(ago, bool) and 0 <= ago < 86_400_000:
            seen = now - ago / 1000.0
            conn.last_input = seen if conn.last_input is None else max(conn.last_input, seen)
        conn.session.last_seen = now

    # ---- accrual and flushing ----------------------------------------------------------------

    def _accrue(self, session: _Session, now: float) -> None:
        """Add the time since the last accrual to the player's highest state, split by UTC hour."""
        start = session.accrued_to
        session.accrued_to = max(start, now)
        if now <= start or not session.connections:
            return
        live = [c for c in self._connections.values() if c.session is session]
        if not live:
            return
        # A tab's state can only drop from active to visible_inactive inside the interval; split there.
        cut = max((c.last_input + ACTIVE_WINDOW_S for c in live if c.visible and c.last_input is not None),
                  default=start)
        pieces = [(start, min(max(cut, start), now), True), (min(max(cut, start), now), now, False)]
        for a, b, early in pieces:
            if b <= a:
                continue
            probe = a if early else b - 1e-6
            state = min(c.state(probe) for c in live)
            self._add(session, state, a, b)

    @staticmethod
    def _add(session: _Session, state: int, a: float, b: float) -> None:
        t = a
        while t < b:
            hour = math.floor(t / 3600.0) * 3600.0
            end = min(b, hour + 3600.0)
            seconds = end - t
            bucket = session.hours.setdefault(hour, [0.0, 0.0, 0.0])
            bucket[state] += seconds
            session.totals[state] += seconds
            session.dirty_hours.add(hour)
            t = end

    def tick(self, now: float) -> None:
        """Accrue every open session and end those idle for 10 minutes."""
        for player_id, session in list(self._sessions.items()):
            self._accrue(session, now)
            if session.closed_at is not None and now - session.closed_at >= SESSION_IDLE_S:
                self._end(session, session.closed_at, "idle_timeout")
                del self._sessions[player_id]

    def flush(self) -> None:
        """Absolute session totals and the engagement hours that changed (idempotent upserts)."""
        for session in self._sessions.values():
            self._flush(session, None, None)

    def _flush(self, session: _Session, ended_at: float | None, end_reason: str | None) -> None:
        for hour in sorted(session.dirty_hours):
            a, v, b = (min(3600.0, round(x, 3)) for x in session.hours[hour])
            self.submit({"op": "session_hours", "session_id": session.id, "world_id": self.world_id,
                         "timeline_id": self.timeline_id, "hour_start": iso(hour), "active_seconds": a,
                         "visible_inactive_seconds": v, "background_seconds": b})
        session.dirty_hours.clear()
        # Keep only the current hour in memory; older hours are final.
        if session.hours:
            latest = max(session.hours)
            session.hours = {latest: session.hours[latest]}
        self.submit({
            "op": "session_update", "id": session.id, "last_seen_at": iso(max(session.last_seen, session.started_at)),
            "connection_count": session.connection_count,
            "active_seconds": round(session.totals[0], 3),
            "visible_inactive_seconds": round(session.totals[1], 3),
            "background_seconds": round(session.totals[2], 3),
            "ended_at": iso(ended_at) if ended_at is not None else None, "end_reason": end_reason,
        })

    def _end(self, session: _Session, ended_at: float, reason: str) -> None:
        session.last_seen = max(session.last_seen, ended_at)
        self._flush(session, max(ended_at, session.started_at), reason)

    def shutdown(self, now: float) -> None:
        for key in list(self._connections):
            self.disconnect(key, now, 1001)
        for session in self._sessions.values():
            self._end(session, now, "server_stop")
        self._sessions.clear()

    # ---- health ------------------------------------------------------------------------------

    def counts(self) -> tuple[int, int]:
        """(connected tabs with a session, connected players)."""
        players = {c.session.player_id for c in self._connections.values()}
        return len(self._connections), len(players)
