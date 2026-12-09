"""Statistics settings, read from the API's environment.

PostgreSQL comes from ``LUXGAME_DB_HOST``, ``LUXGAME_DB_PORT``, ``LUXGAME_DB_NAME``,
``LUXGAME_DB_USER``, ``LUXGAME_DB_PASSWORD`` (Foundry ``postgres_settings`` with the ``LUXGAME_``
prefix). Without a database name and user, statistics are disabled and the game runs as before.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from foundry.postgres.settings import PostgresSettings, postgres_settings

DEFAULT_SPOOL_CAPACITY = 900 * 1024 * 1024  # leaves room on the 1 GB volume for the gap log


@dataclass(frozen=True)
class StatsConfig:
    db: PostgresSettings | None
    spool_dir: Path
    spool_capacity_bytes: int
    memory_limit: int = 20_000           # records waiting for the spool thread
    auto_migrate: bool = False
    aggregate_interval_s: float = 300.0  # derived statistics rebuild
    sample_interval_s: float = 60.0      # operational samples and checkpoints

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> StatsConfig:
        db = None
        if env.get("LUXGAME_DB_NAME", "").strip() and env.get("LUXGAME_DB_USER", "").strip():
            env = dict(env)
            env.setdefault("LUXGAME_DB_APPLICATION_NAME", "luxgame-api")
            db = postgres_settings(env, "LUXGAME_")
        capacity = env.get("LUXGAME_STATS_SPOOL_CAPACITY_BYTES", "").strip()
        return cls(
            db=db,
            spool_dir=Path(env.get("LUXGAME_STATS_SPOOL_DIR", "").strip() or "data/stats-spool"),
            spool_capacity_bytes=int(capacity) if capacity else DEFAULT_SPOOL_CAPACITY,
            auto_migrate=env.get("LUXGAME_STATS_AUTO_MIGRATE", "").strip() == "1",
        )
