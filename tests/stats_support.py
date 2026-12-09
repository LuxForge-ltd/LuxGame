"""Shared helpers for the statistics tests."""

from __future__ import annotations

import os
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

import pytest


def pg_server() -> dict[str, str] | None:
    """The PostgreSQL 17 server for integration tests, from LUXGAME_TEST_PG_* (None: skip)."""
    host = os.environ.get("LUXGAME_TEST_PG_HOST")
    if not host:
        return None
    return {
        "host": host,
        "port": os.environ.get("LUXGAME_TEST_PG_PORT", "5432"),
        "user": os.environ.get("LUXGAME_TEST_PG_USER", "postgres"),
        "password": os.environ.get("LUXGAME_TEST_PG_PASSWORD", ""),
    }


requires_pg = pytest.mark.skipif(pg_server() is None, reason="set LUXGAME_TEST_PG_HOST to run against PostgreSQL 17")


@contextmanager
def fresh_database() -> Iterator[dict[str, str]]:
    """A new empty database; yields the LUXGAME_DB_* environment for it."""
    import psycopg2

    server = pg_server()
    assert server is not None
    name = f"lgtest_{uuid.uuid4().hex[:12]}"
    admin = psycopg2.connect(dbname="postgres", **server)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute(f'CREATE DATABASE "{name}"')
    try:
        yield {
            "LUXGAME_DB_HOST": server["host"], "LUXGAME_DB_PORT": server["port"], "LUXGAME_DB_NAME": name,
            "LUXGAME_DB_USER": server["user"], "LUXGAME_DB_PASSWORD": server["password"],
        }
    finally:
        with admin.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        admin.close()


def connect(env: dict[str, str]):
    import psycopg2

    return psycopg2.connect(dbname=env["LUXGAME_DB_NAME"], host=env["LUXGAME_DB_HOST"], port=env["LUXGAME_DB_PORT"],
                            user=env["LUXGAME_DB_USER"], password=env["LUXGAME_DB_PASSWORD"])


def stats_env(db_env: dict[str, str] | None, spool: Path, **extra: str) -> dict[str, str]:
    env = dict(db_env or {})
    env["LUXGAME_STATS_SPOOL_DIR"] = str(spool)
    env.update(extra)
    return env


class ListSink:
    """Collects submitted records."""

    def __init__(self) -> None:
        self.records: list[dict] = []

    def __call__(self, record: dict) -> None:
        self.records.append(record)

    def ops(self, op: str) -> list[dict]:
        return [r for r in self.records if r.get("op") == op]


def nearest_tree(sim):
    from backend.world_map import PLAYER_SPAWN_TILE

    sx, sy = PLAYER_SPAWN_TILE
    return min((o for o in sim.world.objects.values() if o.kind == "tree"),
               key=lambda o: abs(o.tx - sx) + abs(o.ty - sy))


def run(sim, seconds: float) -> None:
    from backend.simulation import TICK_DT

    for _ in range(int(seconds / TICK_DT)):
        sim.step(TICK_DT)
