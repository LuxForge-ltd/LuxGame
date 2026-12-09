"""Statistics recording without a database: what the simulation reports, sessions and engagement,
the spool and gap accounting, and that statistics can never interrupt gameplay."""

from __future__ import annotations

from fastapi.testclient import TestClient
from stats_support import ListSink, nearest_tree, run

from backend.simulation import WorldSimulation
from backend.stats.config import StatsConfig
from backend.stats.engagement import SessionTracker
from backend.stats.recorder import StatsRecorder
from backend.stats.spool import GapLog, Spool
from backend.stats.writer import Pipeline

BROWSER = "0b6f9a4e-5c1d-4c7e-9f1a-2d3b4c5d6e7f"
TAB_A = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"
TAB_B = "2d3e4f5a-6b7c-4d8e-9fa0-1b2c3d4e5f60"


class Clock:
    def __init__(self, t: float = 1_765_272_000.0) -> None:  # 2025-12-09 09:20 UTC
        self.t = t

    def __call__(self) -> float:
        return self.t


def recorded_sim(clock: Clock | None = None):
    sink = ListSink()
    sim = WorldSimulation()
    rec = StatsRecorder(sink, game_version="test", clock=clock or Clock())
    rec.start(sim)
    sim.observer = rec
    return sim, rec, sink


def test_start_records_run_timeline_period_initial_inventory_and_position():
    sim, rec, sink = recorded_sim()
    assert [r["op"] for r in sink.records[:3]] == ["api_run_start", "timeline", "simulation_period"]
    initial = sink.ops("item_event")
    assert initial and all(r["kind"] == "initial" and r["sim_seconds"] == 0.0 for r in initial)
    robot = {r["item"]: r["quantity"] for r in initial if r["to_id"] == "robot"}
    assert robot == {"logs": 4, "stone": 4, "berries": 3, "planks": 4, "cut_stone": 2}
    assert sink.ops("robot_position")[0]["kind"] == "start"
    seqs = [r["seq"] for r in sink.records if "seq" in r]
    assert seqs == list(range(1, len(seqs) + 1))


def test_gather_instruction_issue_items_and_completion():
    sim, rec, sink = recorded_sim()
    rec.actor = ("s1", "p1")
    tree = nearest_tree(sim)
    task, _notice, _capped = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    rec.actor = (None, None)
    assert task is not None
    run(sim, 40)

    issued = sink.ops("instruction")
    assert len(issued) == 1 and issued[0]["task_type"] == "gather" and issued[0]["subject"] == "logs"
    assert issued[0]["session_id"] == "s1" and issued[0]["requested_seconds"] == 5.0
    gathered = [r for r in sink.ops("item_event") if r["kind"] == "gathered"]
    assert gathered and all(r["instruction_id"] == issued[0]["id"] and r["from_kind"] == "world" for r in gathered)
    assert all(r["session_id"] == "s1" for r in gathered)  # attributed to who issued it
    done = sink.ops("instruction_event")
    assert len(done) == 1 and done[0]["outcome"] == "completed" and done[0]["instruction_id"] == issued[0]["id"]
    assert done[0]["seq"] > max(r["seq"] for r in gathered) and done[0]["history"]["taskId"] == task.id
    assert done[0]["started_sim_seconds"] >= issued[0]["sim_seconds"]
    # Positions: a waypoint or sample row while it walked, never one per tick.
    assert len(sink.ops("robot_position")) < 20
    # Gameplay unchanged: the logs are on the robot.
    assert sim.robot_inventory.count("logs") == 4 + sum(r["quantity"] for r in gathered)


def test_cancel_clear_and_shutdown_outcomes():
    sim, rec, sink = recorded_sim()
    tree = nearest_tree(sim)
    first, _, _ = sim.enqueue_task_with_notice("gather", tree.tx, tree.ty, {"objectId": tree.id, "duration": 20})
    second, _, _ = sim.enqueue_task_with_notice("gather", tree.tx, tree.ty, {"objectId": tree.id, "duration": 20})
    third, _, _ = sim.enqueue_task_with_notice("gather", tree.tx, tree.ty, {"objectId": tree.id, "duration": 20})
    assert first and second and third
    sim.cancel_task(second.id)
    sim.clear_pending_tasks()
    rec.shutdown(sim)
    ends = {r["instruction_id"]: r for r in sink.ops("instruction_event")}
    ids = {r["task_id"]: r["id"] for r in sink.ops("instruction")}
    assert ends[ids[second.id]]["end_reason"] == "cancelled_by_player"
    assert ends[ids[third.id]]["end_reason"] == "queue_cleared"
    assert ends[ids[first.id]]["outcome"] == "abandoned" and ends[ids[first.id]]["end_reason"] == "server_stop"
    assert sink.records[-1]["op"] == "api_run_end"


def test_transfers_between_robot_and_storage_are_ledgered():
    sim, rec, sink = recorded_sim()
    box_id = next(iter(sim.containers))
    obj = sim.world.objects[box_id]
    sim.robot.x, sim.robot.y = (obj.tx + 1.5) * 16, (obj.ty + 0.5) * 16
    slot = next(i for i, s in enumerate(sim.robot_inventory.slots) if s is not None and s.item == "logs")
    result = sim.handle_inventory_command({"type": "inventory:transfer", "from": "robot", "to": box_id,
                                           "fromSlot": slot, "qty": 2})
    assert result["ok"], result
    moved = [r for r in sink.ops("item_event") if r["kind"] == "transferred"]
    assert moved == [moved[0]] and moved[0]["quantity"] == 2 and moved[0]["from_kind"] == "robot"
    assert moved[0]["to_kind"] == "container" and moved[0]["to_id"] == box_id


def test_a_failing_observer_never_interrupts_the_simulation():
    class Broken:
        calls = 0

        def __getattr__(self, name):
            def boom(*_args):
                Broken.calls += 1
                raise RuntimeError("statistics down")
            return boom

    sim = WorldSimulation()
    sim.observer = Broken()
    tree = nearest_tree(sim)
    task, _, _ = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    assert task is not None
    run(sim, 40)
    assert sim.robot_inventory.count("logs") > 4
    assert Broken.calls > 0


def test_engagement_counts_a_player_once_across_tabs():
    sink, clock = ListSink(), Clock()
    tracker = SessionTracker(sink, api_run_id="r", world_id="w", timeline_id="t", game_version="test")
    tracker.hello("a", {"browserId": BROWSER, "tabId": TAB_A, "platform": "desktop", "visible": True,
                        "inputAgoMs": 0}, clock.t)
    tracker.hello("b", {"browserId": BROWSER, "tabId": TAB_B, "visible": True, "inputAgoMs": 0}, clock.t)
    assert len(sink.ops("session_open")) == 1 and len(sink.ops("connection_open")) == 2
    clock.t += 30
    tracker.tick(clock.t)        # both active: 30 s active, once
    clock.t += 60
    tracker.tick(clock.t)        # input 90 s ago: active until 60 s, then visible but idle
    tracker.heartbeat("a", {"visible": False}, clock.t)
    tracker.heartbeat("b", {"visible": False}, clock.t)
    clock.t += 30
    tracker.tick(clock.t)        # no tab visible: background
    tracker.flush()
    update = sink.ops("session_update")[-1]
    assert update["active_seconds"] == 60.0
    assert update["visible_inactive_seconds"] == 30.0
    assert update["background_seconds"] == 30.0
    hours = sink.ops("session_hours")
    assert sum(h["active_seconds"] + h["visible_inactive_seconds"] + h["background_seconds"] for h in hours) == 120.0


def test_sessions_survive_quick_reconnects_and_end_after_ten_idle_minutes():
    sink, clock = ListSink(), Clock()
    tracker = SessionTracker(sink, api_run_id="r", world_id="w", timeline_id="t", game_version="test")
    hello = {"browserId": BROWSER, "tabId": TAB_A, "visible": True}
    tracker.hello("a", hello, clock.t)
    clock.t += 10
    tracker.disconnect("a", clock.t, 1006)
    clock.t += 120
    tracker.hello("a2", hello, clock.t)  # reconnect within 10 minutes: same session
    assert len(sink.ops("session_open")) == 1
    tracker.disconnect("a2", clock.t + 5, 1000)
    last_disconnect = clock.t + 5
    clock.t += 700
    tracker.tick(clock.t)
    ended = [u for u in sink.ops("session_update") if u["ended_at"]]
    assert len(ended) == 1 and ended[0]["end_reason"] == "idle_timeout"
    from backend.stats.recorder import iso
    assert ended[0]["ended_at"] == iso(last_disconnect)
    assert ended[0]["background_seconds"] + ended[0]["visible_inactive_seconds"] + ended[0]["active_seconds"] == 15.0


def test_engagement_splits_at_utc_hours():
    sink = ListSink()
    start = 1_765_274_340.0  # 09:59:00 UTC
    tracker = SessionTracker(sink, api_run_id="r", world_id="w", timeline_id="t", game_version="test")
    tracker.hello("a", {"browserId": BROWSER, "tabId": TAB_A, "visible": False}, start)
    tracker.tick(start + 120)
    tracker.flush()
    hours = sorted((h["hour_start"], h["background_seconds"]) for h in sink.ops("session_hours"))
    assert [s for _h, s in hours] == [60.0, 60.0]


def test_invalid_hello_is_ignored():
    sink = ListSink()
    tracker = SessionTracker(sink, api_run_id="r", world_id="w", timeline_id="t", game_version="test")
    assert tracker.hello("a", {"browserId": "not-a-uuid", "tabId": TAB_A}, 0.0) is None
    assert sink.records == []


def test_spool_round_trip_capacity_and_torn_lines(tmp_path):
    spool = Spool(tmp_path, capacity_bytes=600, run_id="run")
    records = [{"op": "x", "n": i, "pad": "y" * 40} for i in range(20)]
    written = spool.append(records)
    assert 0 < written < 20 and spool.bytes <= 600
    spool.seal_if_due(force=True)
    [segment] = spool.sealed()
    with open(segment, "ab") as handle:
        handle.write(b'{"op": "torn')
    back, bad = Spool.read(segment)
    assert [r["n"] for r in back] == list(range(written)) and bad == 1
    spool.remove(segment)
    assert spool.sealed() == []


def test_lost_records_open_a_gap_with_exact_seqs_and_recover(tmp_path):
    config = StatsConfig(db=None, spool_dir=tmp_path, spool_capacity_bytes=10_000, memory_limit=10)
    pipeline = Pipeline(config, "run-1")
    for seq in range(1, 11):
        pipeline.submit({"op": "robot_position", "timeline_id": "t", "world_id": "w", "seq": seq})
    pipeline.submit({"op": "instruction", "id": "i-lost", "timeline_id": "t", "world_id": "w", "seq": 11})
    pipeline.submit({"op": "instruction_event", "instruction_id": "i-lost", "timeline_id": "t", "world_id": "w",
                     "seq": 12})
    assert pipeline.gaps.open_count == 1 and pipeline.status() == "degraded"
    # Memory drains (the spooler ran), records are kept again and the gap closes by itself.
    pipeline._drain_memory_to_spool()
    pipeline.submit({"op": "item_event", "instruction_id": "i-lost", "timeline_id": "t", "world_id": "w", "seq": 13})
    assert pipeline.gaps.open_count == 0
    [(gap, _v)] = pipeline.gaps.unsynced()
    assert (gap["first_lost_seq"], gap["last_lost_seq"]) == (11, 12) and gap["gap_end"] is not None
    assert gap["dropped"] == {"instruction": 1, "instruction_event": 1}
    kept = pipeline._memory[-1][1]
    assert kept["instruction_id"] is None  # its issue row was lost, so the reference is cleared


def test_gap_log_survives_a_restart(tmp_path):
    log = GapLog(tmp_path / "gaps.json", "run-1")
    log.lost({"op": "item_event", "timeline_id": "t", "world_id": "w", "seq": 5}, "spool_full", "2026-12-09T10:00:00+00:00")
    log.save(force=True)
    again = GapLog(tmp_path / "gaps.json", "run-2")
    [(gap, _v)] = again.unsynced()
    assert gap["gap_end"] is not None and gap["first_lost_seq"] == 5 and gap["last_lost_seq"] == 5


def test_health_reports_statistics_disabled_without_a_database():
    from backend.main import app

    with TestClient(app) as client:
        body = client.get("/api/health").json()
    assert body["status"] == "ok" and body["statistics"]["status"] == "disabled"
