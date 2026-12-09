"""Statistics against a real PostgreSQL 17 server (set LUXGAME_TEST_PG_HOST, _PORT, _USER, _PASSWORD).

Each test gets its own empty database. The migration is applied with Foundry's forward-only
runner, exactly as `python -m backend.stats.schema migrate` does.
"""

from __future__ import annotations

import time

import pytest
from stats_support import connect, fresh_database, nearest_tree, requires_pg, run, stats_env

from backend.simulation import WorldSimulation
from backend.stats import aggregate, schema
from backend.stats.config import StatsConfig
from backend.stats.service import StatsService

pytestmark = requires_pg

BROWSER = "0b6f9a4e-5c1d-4c7e-9f1a-2d3b4c5d6e7f"
TAB = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"


@pytest.fixture
def db():
    with fresh_database() as env:
        yield env


def migrate(env):
    manager = StatsConfig.from_env(env).db.manager()
    try:
        return schema.migrate(manager)
    finally:
        manager.close()


def q(env, sql, params=None):
    with connect(env) as conn, conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def wait_until(predicate, timeout=15.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.1)
    return False


def play_a_session(service: StatsService, sim: WorldSimulation, key="ws-1") -> None:
    """A player connects, gathers a tree, and leaves."""
    service.client_message(key, "client:hello", {"type": "client:hello", "browserId": BROWSER, "tabId": TAB,
                                                 "platform": "desktop", "clientFamily": "edge", "visible": True,
                                                 "inputAgoMs": 0})
    service.client_message(key, "gather:quick", {})
    tree = nearest_tree(sim)
    with service.acting(key):
        sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    run(sim, 40)
    service.disconnected(key, 1000)


def test_foundry_runner_applies_the_migration_once(db):
    manager = StatsConfig.from_env(db).db.manager()
    try:
        before = schema.status(manager)
        assert before.pending == ("0001_statistics",) and not before.is_current
        assert schema.migrate(manager) == ("0001_statistics",)
        assert schema.migrate(manager) == ()
        assert schema.status(manager).is_current
    finally:
        manager.close()
    assert q(db, "SELECT name FROM luxgame.worlds WHERE is_default") == [("Meadow",)]


def test_a_played_session_is_recorded_and_aggregated(db, tmp_path):
    migrate(db)
    sim = WorldSimulation()
    service = StatsService(sim, stats_env(db, tmp_path))
    service.start()
    play_a_session(service, sim)
    service.on_tick(0.0, 0.05, 0)
    service.stop()
    assert service.pipeline.spool.sealed() == [], "the writer drained the spool before stopping"

    [(origin,)] = q(db, "SELECT origin FROM luxgame.timelines")
    assert origin == "genesis"
    assert q(db, "SELECT end_reason FROM luxgame.api_runs") == [("shutdown",)]
    assert q(db, "SELECT end_reason FROM luxgame.simulation_periods") == [("shutdown",)]
    [(itype, outcome, session)] = q(db, """SELECT i.task_type, e.outcome, i.session_id IS NOT NULL
                                             FROM luxgame.instructions i
                                             JOIN luxgame.instruction_events e ON e.instruction_id = i.id""")
    assert (itype, outcome, session) == ("gather", "completed", True)
    [(gathered,)] = q(db, "SELECT sum(quantity) FROM luxgame.item_events WHERE kind = 'gathered' AND item = 'logs'")
    assert gathered >= 1
    assert q(db, "SELECT count(*) FROM luxgame.item_events WHERE kind = 'initial'")[0][0] == 5
    assert q(db, "SELECT kind FROM luxgame.robot_positions ORDER BY seq LIMIT 1") == [("start",)]
    [(sessions, reason, connected)] = q(db, "SELECT count(*), max(end_reason), sum(connected_seconds) "
                                            "FROM luxgame.gameplay_sessions")
    assert sessions == 1 and reason == "server_stop" and connected > 0
    assert q(db, "SELECT count(*) FROM luxgame.connections WHERE disconnected_at IS NOT NULL")[0][0] == 1
    assert q(db, "SELECT method, platform, client_family FROM luxgame.logins") == [("anonymous", "desktop", "edge")]
    assert q(db, "SELECT count(*) FROM luxgame.session_hours")[0][0] >= 1
    metrics = dict(q(db, "SELECT metric, sum(value) FROM luxgame.timeline_metrics_hourly GROUP BY metric"))
    assert metrics["sim.seconds"] == pytest.approx(40.0, abs=0.2)
    assert metrics["robot.distance_tiles"] > 0
    # Seq is gap-free across every event table of the timeline.
    [(n, lo, hi)] = q(db, """SELECT count(*), min(seq), max(seq) FROM (
        SELECT seq FROM luxgame.instructions UNION ALL SELECT seq FROM luxgame.instruction_events
        UNION ALL SELECT seq FROM luxgame.item_events UNION ALL SELECT seq FROM luxgame.world_change_events
        UNION ALL SELECT seq FROM luxgame.gameplay_events UNION ALL SELECT seq FROM luxgame.robot_positions) s""")
    assert (lo, hi) == (1, n)
    assert q(db, "SELECT status FROM luxgame.timeline_integrity") == [("complete",)]

    with connect(db) as conn:
        aggregate.rebuild(conn)  # the writer may already have done this pass
    [(owned, initial, produced)] = q(db, "SELECT owned, initial, produced FROM luxgame.timeline_item_totals "
                                         "WHERE item = 'logs'")
    assert (initial, owned) == (4, 4 + produced) and produced == gathered
    assert q(db, "SELECT milestone FROM luxgame.timeline_milestones") == [("first_gathered:logs",)]
    [(players, completed)] = q(db, "SELECT players, instructions_completed FROM luxgame.timeline_daily")
    assert (players, completed) == (1, 1)
    assert q(db, "SELECT instructions_issued, logins FROM luxgame.player_daily") == [(1, 1)]
    assert q(db, "SELECT count(*) FROM luxgame.derived_dirty_timeline_days")[0][0] == 0


def test_records_wait_in_the_spool_while_the_database_is_down_then_replay(db, tmp_path):
    migrate(db)
    down = dict(db, LUXGAME_DB_PORT="1")  # nothing listens there
    sim = WorldSimulation()
    service = StatsService(sim, stats_env(down, tmp_path))
    service.start()
    play_a_session(service, sim)
    assert wait_until(lambda: service.pipeline.db_state == "unreachable")
    assert service.health()["status"] == "spooling"
    service.stop()
    assert service.pipeline.spool.sealed(), "records are kept on disk"
    assert q(db, "SELECT count(*) FROM luxgame.instructions")[0][0] == 0

    # The next API start (same spool volume) replays them before its own records.
    sim2 = WorldSimulation()
    service2 = StatsService(sim2, stats_env(db, tmp_path))
    service2.start()
    assert wait_until(lambda: not service2.pipeline.spool.sealed()
                      and q(db, "SELECT count(*) FROM luxgame.timelines")[0][0] == 2)
    service2.stop()
    assert q(db, "SELECT count(*) FROM luxgame.instructions")[0][0] == 1
    assert sorted(o for (o,) in q(db, "SELECT origin FROM luxgame.timelines")) == ["genesis", "reset"]
    assert q(db, "SELECT count(*) FROM luxgame.api_runs WHERE end_reason = 'shutdown'")[0][0] == 2


def test_replaying_a_segment_twice_changes_nothing(db, tmp_path):
    migrate(db)
    sim = WorldSimulation()
    service = StatsService(sim, stats_env(dict(db, LUXGAME_DB_PORT="1"), tmp_path))
    service.start()
    play_a_session(service, sim)
    service.stop()
    segments = service.pipeline.spool.sealed()
    assert segments
    for segment in segments:  # as if a commit was acknowledged too late and the segment kept
        segment.with_name(segment.name.replace("seg-", "seg-0", 1)).write_bytes(segment.read_bytes())

    service2 = StatsService(WorldSimulation(), stats_env(db, tmp_path))
    service2.start()
    assert wait_until(lambda: not service2.pipeline.spool.sealed())
    service2.stop()
    [(rows, ids, instructions)] = q(db, "SELECT count(*), count(DISTINCT id), "
                                        "(SELECT count(*) FROM luxgame.instructions) FROM luxgame.item_events")
    assert rows == ids and instructions == 1
    assert service2.pipeline.rejected == 0


def test_a_crashed_run_is_closed_and_marked_on_the_next_start(db, tmp_path):
    migrate(db)
    sim = WorldSimulation()
    service = StatsService(sim, stats_env(db, tmp_path))
    service.start()
    play_a_session(service, sim, key="ws-crash")
    service.client_message("ws-2", "client:hello", {"browserId": BROWSER, "tabId": TAB, "visible": True})
    assert wait_until(lambda: q(db, "SELECT count(*) FROM luxgame.connections")[0][0] == 2)
    # A crash: the process vanishes; no shutdown records, threads simply stop.
    service.pipeline._stop.set()
    time.sleep(0.6)

    sim2 = WorldSimulation()
    service2 = StatsService(sim2, stats_env(db, tmp_path))
    service2.start()
    service2.client_message("ws-3", "client:hello", {"browserId": BROWSER, "tabId": TAB, "visible": True})
    assert wait_until(lambda: q(db, "SELECT count(*) FROM luxgame.gameplay_sessions")[0][0] == 2)
    service2.stop()
    runs = dict(q(db, "SELECT id::text, end_reason FROM luxgame.api_runs"))
    assert runs[service.recorder.api_run_id] == "crash" and runs[service2.recorder.api_run_id] == "shutdown"
    assert q(db, "SELECT end_reason FROM luxgame.simulation_periods WHERE api_run_id = %s",
             (service.recorder.api_run_id,)) == [("crash",)]
    reasons = sorted(r for (r,) in q(db, "SELECT end_reason FROM luxgame.gameplay_sessions"))
    assert reasons == ["recovered", "server_stop"]
    assert q(db, "SELECT reason, counts_exact FROM luxgame.recording_gaps") == [("process_crash", False)]
    status = dict(q(db, "SELECT timeline_id::text, status FROM luxgame.timeline_integrity"))
    assert status[service.recorder.timeline_id] == "incomplete"
    assert status[service2.recorder.timeline_id] == "complete"


def test_lost_records_become_a_recorded_gap(db, tmp_path):
    migrate(db)
    sim = WorldSimulation()
    # A tiny spool and memory buffer, and a database that is down, so records must be dropped.
    env = stats_env(dict(db, LUXGAME_DB_PORT="1"), tmp_path, LUXGAME_STATS_SPOOL_CAPACITY_BYTES="4000")
    service = StatsService(sim, env)
    service.config = StatsConfig(**{**service.config.__dict__, "memory_limit": 40})
    service.start()
    play_a_session(service, sim)
    for _ in range(200):
        service.gameplay("animal_called", {"animalId": "sheep_1"})
        time.sleep(0.002)
    assert wait_until(lambda: service.pipeline.gaps.open_count == 1)
    assert service.health()["status"] == "degraded" and service.health()["droppedEvents"] > 0
    service.stop()

    sim2 = WorldSimulation()
    service2 = StatsService(sim2, stats_env(db, tmp_path))
    service2.start()
    assert wait_until(lambda: not service2.pipeline.gaps.unsynced() and not service2.pipeline.spool.sealed())
    service2.stop()
    gaps = q(db, "SELECT reason, first_lost_seq, last_lost_seq, counts_exact, gap_end IS NOT NULL "
                 "FROM luxgame.recording_gaps WHERE timeline_id = %s AND reason <> 'process_crash'",
             (service.recorder.timeline_id,))
    # A burst faster than the spooler can also overflow memory before the spool fills ('other').
    assert "spool_full" in {r for r, *_ in gaps}
    assert all(r in ("spool_full", "other") and exact and closed and first <= last
               for r, first, last, exact, closed in gaps)
    # The shutdown records were lost too, so the next start closed that run as a crash.
    assert q(db, "SELECT end_reason FROM luxgame.api_runs WHERE id = %s",
             (service.recorder.api_run_id,)) == [("crash",)]
    status = dict(q(db, "SELECT timeline_id::text, status FROM luxgame.timeline_integrity"))
    assert status[service.recorder.timeline_id] == "incomplete"


def test_late_events_mark_old_buckets_for_rebuilding(db, tmp_path):
    migrate(db)
    sim = WorldSimulation()
    service = StatsService(sim, stats_env(db, tmp_path))
    service.start()
    play_a_session(service, sim)
    service.stop()
    with connect(db) as conn:
        aggregate.rebuild(conn)
    [(before,)] = q(db, "SELECT produced FROM luxgame.timeline_item_totals WHERE item = 'logs'")
    # A replayed event from earlier arrives late.
    with connect(db) as conn, conn.cursor() as cur:
        cur.execute("""INSERT INTO luxgame.item_events (id, world_id, timeline_id, api_run_id, occurred_at, sim_seconds,
                         seq, item, quantity, kind, from_kind, from_id, to_kind, to_id)
                       SELECT gen_random_uuid(), world_id, id, created_by_api_run_id, created_at, 1, 100000, 'logs', 3,
                              'gathered', 'world', 'tree_x', 'robot', 'robot' FROM luxgame.timelines""")
        conn.commit()
        aggregate.rebuild(conn)  # the writer may already have done this pass
    [(after,)] = q(db, "SELECT produced FROM luxgame.timeline_item_totals WHERE item = 'logs'")
    assert after == before + 3


def test_statistics_wait_while_the_migration_is_pending(db, tmp_path):
    sim = WorldSimulation()
    service = StatsService(sim, stats_env(db, tmp_path))
    service.start()
    play_a_session(service, sim)
    assert wait_until(lambda: service.pipeline.db_state == "migration_pending")
    health = service.health()
    assert health["migrationsPending"] == ["0001_statistics"] and health["status"] == "spooling"
    service.stop()
    assert service.pipeline.spool.sealed()
    migrate(db)
    service2 = StatsService(WorldSimulation(), stats_env(db, tmp_path))
    service2.start()
    assert wait_until(lambda: q(db, "SELECT count(*) FROM luxgame.instructions")[0][0] == 1)
    service2.stop()


def _psql_command(dbname: str) -> list[str] | None:
    import os
    import shutil

    container = os.environ.get("LUXGAME_TEST_PG_CONTAINER")
    if container:
        return ["docker", "exec", "-i", container, "psql", "-U", os.environ.get("LUXGAME_TEST_PG_USER", "postgres"),
                "-d", dbname, "-v", "ON_ERROR_STOP=1", "-q"]
    if shutil.which("psql"):
        from stats_support import pg_server

        s = pg_server()
        return ["psql", "-h", s["host"], "-p", s["port"], "-U", s["user"], "-d", dbname, "-v", "ON_ERROR_STOP=1", "-q"]
    return None


def test_targeted_schema_regression_suite(db):
    """The 96 targeted PostgreSQL tests of migration 0001 revision 2, on the migration as Foundry applied it."""
    import os
    import subprocess
    from pathlib import Path

    command = _psql_command(db["LUXGAME_DB_NAME"])
    if command is None:
        pytest.skip("needs psql, or LUXGAME_TEST_PG_CONTAINER naming the PostgreSQL container")
    migrate(db)
    with connect(db) as conn, conn.cursor() as cur:  # the suite creates this role; a previous run may have left it
        cur.execute("DROP ROLE IF EXISTS luxgame_app")
        conn.commit()
    suite = Path(__file__).with_name("sql") / "test_0001_statistics.sql"
    result = subprocess.run(command, input=suite.read_bytes(), capture_output=True, timeout=120,
                            env={**os.environ, "PGPASSWORD": os.environ.get("LUXGAME_TEST_PG_PASSWORD", "")})
    out = result.stdout.decode("utf-8", "replace")
    assert result.returncode == 0, out[-3000:] + result.stderr.decode("utf-8", "replace")[-2000:]
    import re

    passed, failed = map(int, re.findall(r"^\s*(\d+)\s*\|\s*(\d+)\s*$", out, re.M)[-1])
    assert (passed, failed) == (96, 0)
