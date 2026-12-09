"""The statistics schema, applied with Foundry's forward-only migration runner.

Migrations are never applied implicitly by a deploy: run ``python -m backend.stats.schema
migrate`` (or set ``LUXGAME_STATS_AUTO_MIGRATE=1``) once the operator has approved it. Until the
schema is current the API keeps every statistics record in its disk spool.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from foundry.postgres.lifecycle import ForwardOnlyMigrations, MigrationStatus
from foundry.postgres.orchestrator import PostgresManagerOrchestrator

from .config import StatsConfig

MIGRATIONS_DIR = Path(__file__).with_name("migrations")
# Every migration, in order. Append new ones; never edit or reorder an applied one.
MIGRATION_ORDER = ("0001_statistics",)
# pg_advisory_lock key unique to LuxGame, so two runners apply each migration once.
LOCK_KEY = 0x4C757847616D6501  # "LuxGame" + 01
METADATA_TABLE = "luxgame_migrations"


def migrations() -> ForwardOnlyMigrations:
    return ForwardOnlyMigrations(
        MIGRATIONS_DIR, MIGRATION_ORDER, lock_key=LOCK_KEY, metadata_table=METADATA_TABLE
    )


def status(manager: PostgresManagerOrchestrator) -> MigrationStatus:
    return migrations().status(manager)


def migrate(manager: PostgresManagerOrchestrator) -> tuple[str, ...]:
    return migrations().migrate(manager)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m backend.stats.schema")
    parser.add_argument("command", choices=("status", "migrate"))
    args = parser.parse_args(argv)
    config = StatsConfig.from_env(os.environ)
    if config.db is None:
        print("LUXGAME_DB_NAME and LUXGAME_DB_USER are not set: statistics are disabled", file=sys.stderr)
        return 2
    manager = config.db.manager()
    try:
        if args.command == "status":
            st = status(manager)
            print(f"applied: {', '.join(st.applied) or '-'}")
            print(f"pending: {', '.join(st.pending) or '-'}")
            return 0 if st.is_current else 1
        applied = migrate(manager)
        print(f"applied: {', '.join(applied) or 'nothing (already current)'}")
        return 0
    finally:
        manager.close()


if __name__ == "__main__":
    raise SystemExit(main())
