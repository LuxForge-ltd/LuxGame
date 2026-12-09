"""Regression tests for the robot instruction rules that make LuxGame play the way it does.

They pin the behaviour verified in the browser on 2026-12-09: five-second quick-click steps up
to 60 seconds, a 24-hour working queue, sequential execution, activity history, and manual
movement only while the queue is empty. They drive the simulation directly, without a server.
"""

from __future__ import annotations

import pytest

from backend.simulation import (
    MAX_QUEUE_CAPACITY_SEC,
    QUICK_GATHER_MAX_SEC,
    QUICK_GATHER_STEP_SEC,
    TICK_DT,
    WorldSimulation,
)
from backend.world_map import PLAYER_SPAWN_TILE


def nearest(sim: WorldSimulation, kind: str):
    """The resource of this kind closest to the robot's spawn tile."""
    sx, sy = PLAYER_SPAWN_TILE
    candidates = [o for o in sim.world.objects.values() if o.kind == kind]
    return min(candidates, key=lambda o: (abs(o.tx - sx) + abs(o.ty - sy), o.id))


def run(sim: WorldSimulation, seconds: float) -> None:
    for _ in range(int(round(seconds / TICK_DT))):
        sim.step(TICK_DT)


@pytest.fixture
def sim() -> WorldSimulation:
    return WorldSimulation()


def test_quick_click_adds_five_second_steps_up_to_sixty(sim):
    tree = nearest(sim, "tree")
    task, notice, capped = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    assert task is not None and notice is None and not capped
    assert task.duration == QUICK_GATHER_STEP_SEC == 5.0

    for _ in range(11):
        again, notice, capped = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
        assert again is task
    assert task.duration == QUICK_GATHER_MAX_SEC == 60.0

    again, notice, capped = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    assert again is task and capped
    assert notice == "Quick assign limit (60s) reached"
    assert task.duration == 60.0


def test_quick_click_on_another_resource_starts_a_new_instruction(sim):
    tree, rock = nearest(sim, "tree"), nearest(sim, "rock")
    first, _, _ = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    second, _, _ = sim.enqueue_quick_gather(rock.tx, rock.ty, rock.id)
    assert first is not None and second is not None and first is not second
    assert sim.active_task is first
    assert [t.id for t in sim.pending_tasks] == [second.id]


def test_menu_duration_is_kept_and_queue_is_capped_at_24_hours(sim):
    rock = nearest(sim, "rock")
    task, notice, capped = sim.enqueue_task_with_notice(
        "gather", rock.tx, rock.ty, {"objectId": rock.id, "duration": 60}
    )
    assert task is not None and task.duration == 60.0 and not capped

    big, notice, capped = sim.enqueue_task_with_notice(
        "gather", rock.tx, rock.ty, {"objectId": rock.id, "duration": MAX_QUEUE_CAPACITY_SEC}
    )
    assert big is not None and capped
    assert notice == "Capped at remaining 24h queue capacity"
    assert sim.get_used_capacity_seconds() == pytest.approx(MAX_QUEUE_CAPACITY_SEC)

    none, notice, capped = sim.enqueue_task_with_notice(
        "gather", rock.tx, rock.ty, {"objectId": rock.id, "duration": 10}
    )
    assert none is None and notice == "24h queue limit reached"


def test_ten_second_adjustments_and_removal_at_zero(sim):
    tree, rock = nearest(sim, "tree"), nearest(sim, "rock")
    sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    pending, _, _ = sim.enqueue_quick_gather(rock.tx, rock.ty, rock.id)

    ok, _, _ = sim.adjust_task_duration(pending.id, delta_seconds=10)
    assert ok and pending.duration == 15.0
    ok, _, _ = sim.adjust_task_duration(pending.id, delta_seconds=-10)
    assert ok and pending.duration == 5.0
    ok, _, _ = sim.adjust_task_duration(pending.id, delta_seconds=-10)
    assert ok and sim._find_task(pending.id) is None


def test_manual_movement_only_when_the_queue_is_empty(sim):
    sx, sy = PLAYER_SPAWN_TILE
    assert sim.start_manual_move(sx + 2, sy) is not None

    tree = nearest(sim, "tree")
    sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    assert sim.has_assigned_work()
    assert sim.start_manual_move(sx - 2, sy) is None

    sim.clear_all_tasks()
    assert not sim.has_assigned_work()
    assert sim.start_manual_move(sx - 2, sy) is not None


def test_instructions_run_in_order_and_record_history(sim):
    tree, rock = nearest(sim, "tree"), nearest(sim, "rock")
    logs, stone = sim.materials["logs"], sim.materials["stone"]
    first, _, _ = sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    second, _, _ = sim.enqueue_quick_gather(rock.tx, rock.ty, rock.id)

    run(sim, 60)

    assert not sim.has_assigned_work()
    assert sim.materials["logs"] > logs
    assert sim.materials["stone"] > stone
    history = sim.get_activity_history_snapshot()
    assert [h["taskId"] for h in history][-2:] in ([first.id, second.id], [second.id, first.id])
    by_task = {h["taskId"]: h for h in history}
    assert by_task[first.id]["status"] == "completed"
    assert by_task[first.id]["resource"] == "logs"
    assert by_task[first.id]["summary"].startswith("Gathered ")
    assert by_task[second.id]["resource"] == "stone"
