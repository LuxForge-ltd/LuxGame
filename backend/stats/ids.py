"""Identifiers for statistics rows.

Event ids are UUIDv7 (RFC 9562): time ordered, made when the change happens, and reused when a
write is retried, so replays never duplicate a row. Anonymous players and their browser
identities get name-based ids (UUIDv5) from the random browser id, so the same browser always
maps to the same player without reading the database first.
"""

from __future__ import annotations

import os
import threading
import time
import uuid

_NAMESPACE = uuid.UUID("6f1b0c43-3c55-4f8e-9a0e-5d2a6c4e7b10")
_lock = threading.Lock()
_last_ms = 0
_counter = 0


def uuid7() -> str:
    """A UUIDv7 string; monotonic within this process even for several ids per millisecond."""
    global _last_ms, _counter
    with _lock:
        ms = time.time_ns() // 1_000_000
        if ms <= _last_ms:
            ms = _last_ms
            _counter += 1
            if _counter > 0xFFF:  # 12-bit counter exhausted: borrow the next millisecond
                ms += 1
                _counter = 0
        else:
            _counter = int.from_bytes(os.urandom(2), "big") & 0x3FF
        _last_ms = ms
        counter = _counter
    rand_b = int.from_bytes(os.urandom(8), "big") & ((1 << 62) - 1)
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= (counter & 0xFFF) << 64
    value |= 0b10 << 62
    value |= rand_b
    return str(uuid.UUID(int=value))


def browser_player_id(browser_id: str) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"player:browser:{browser_id}"))


def browser_identity_id(browser_id: str) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"identity:browser:{browser_id}"))
