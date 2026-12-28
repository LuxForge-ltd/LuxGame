"""Gameplay tests for physical inventory in the simulation: gathering into the robot, storage
boxes, dropping and collecting, crafting from the robot, reach, and the untouched task queue.

They drive WorldSimulation directly through the same intents the browser sends.
"""

from __future__ import annotations

import pytest

from backend import inventory as inv
from backend.inventory import Slot
from backend.simulation import TICK_DT, WorldSimulation
from backend.world_map import PLAYER_SPAWN_TILE, tile_center_px

NEAR_BOXES = (17, 14)  # walkable tile beside all three starter boxes at (16..18, 13)


def run(sim: WorldSimulation, seconds: float) -> None:
    for _ in range(int(round(seconds / TICK_DT))):
        sim.step(TICK_DT)


def put_robot(sim: WorldSimulation, tile) -> None:
    sim.robot.x, sim.robot.y = tile_center_px(*tile)
    sim.robot.waypoints.clear()


def nearest(sim: WorldSimulation, kind: str):
    rx, ry = sim._robot_tile()
    return min(
        (o for o in sim.world.objects.values() if o.kind == kind),
        key=lambda o: (abs(o.tx - rx) + abs(o.ty - ry), o.id),
    )


def cmd(sim: WorldSimulation, kind: str, **fields):
    return sim.handle_inventory_command({"type": kind, **fields})


def boxes(sim: WorldSimulation):
    return sorted(sim.containers)


def clear_robot(sim: WorldSimulation) -> None:
    sim.robot_inventory.slots = [None] * sim.robot_inventory.capacity


@pytest.fixture
def sim() -> WorldSimulation:
    return WorldSimulation()


@pytest.fixture
def near(sim: WorldSimulation) -> WorldSimulation:
    put_robot(sim, NEAR_BOXES)
    return sim


def test_starting_world_has_robot_inventory_and_test_boxes(sim):
    assert sim.robot_inventory.capacity == 27
    assert sim.robot_inventory.count("logs") == 4
    assert len(sim.containers) == 3
    capacities = sorted(c.inventory.capacity for c in sim.containers.values())
    assert capacities == [9, 18, 27]
    payload = sim.get_world_init_payload()
    assert payload["inventory"]["capacity"] == 27 and len(payload["containers"]) == 3
    assert payload["materials"]["logs"] == 4 and "items" in payload["catalog"]


def test_materials_is_a_derived_total(sim):
    with pytest.raises(AttributeError):
        sim.materials = {}  # there is no stored count to overwrite
    sim.robot_inventory.slots[20] = Slot("stone", 7)
    assert sim.materials["stone"] == 4 + 7


def test_gathering_fills_the_robot_inventory(sim):
    tree = nearest(sim, "tree")
    sim.enqueue_quick_gather(tree.tx, tree.ty, tree.id)
    run(sim, 30)
    assert not sim.has_assigned_work()
    gathered = sim.robot_inventory.count("logs") - 4
    assert gathered >= 3
    assert sim.robot_inventory.slots[0].item == "logs"  # merged into the starter stack


def test_gathering_stops_cleanly_when_full_and_the_queue_moves_on(sim):
    robot = sim.robot_inventory
    robot.slots = [Slot("stone", 100) for _ in range(robot.capacity)]
    robot.slots[0] = Slot("logs", 98)  # every slot taken, two logs of room
    before = sim.materials["logs"]
    tree, rock = nearest(sim, "tree"), nearest(sim, "berry_bush")
    first, _, _ = sim.enqueue_task_with_notice("gather", tree.tx, tree.ty, {"objectId": tree.id, "duration": 60})
    second, _, _ = sim.enqueue_quick_gather(rock.tx, rock.ty, rock.id)
    run(sim, 40)
    assert sim.materials["logs"] == before + 2
    assert first.status == "blocked" and first.blocked_reason == "Inventory full"
    entry = next(h for h in sim.activity_history if h["taskId"] == first.id)
    assert entry["quantity"] == 2 and entry["summary"].endswith("Inventory full.")
    assert first.duration < 60  # not left pretending to work
    assert second.status == "blocked"  # berries have no room at all: ended at once, nothing lost
    assert not sim.has_assigned_work()


def test_transfer_one_stack_and_partial(near):
    box_id = boxes(near)[2]  # 9 slots
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 0, "qty": 1})
    assert r["ok"] and r["moved"] == 1
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 0, "qty": 3})
    assert r["moved"] == 3 and near.robot_inventory.slots[0] is None
    box = near.containers[box_id].inventory
    box.slots = [Slot("stone", 100) for _ in range(9)]
    box.slots[8] = Slot("logs", 98)
    near.robot_inventory.slots[0] = Slot("logs", 10)
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 0, "qty": 10})
    assert r["moved"] == 2 and near.robot_inventory.count("logs") == 8 and "rest" in r["notice"]


def test_split_survives_a_changed_source(near):
    box_id = boxes(near)[0]
    near.robot_inventory.slots[0] = Slot("logs", 7)
    held = (7 + 1) // 2  # picked up half, rounded up
    near.robot_inventory.slots[0].qty = 2  # something else used the stack meanwhile
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 0, "toSlot": 4, "qty": held})
    assert r["moved"] == 2 and near.materials["logs"] == 2
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 0, "toSlot": 4, "qty": held})
    assert not r["ok"] and near.materials["logs"] == 2  # empty source: nothing invented


def test_drag_rearranges_inside_one_inventory_despite_lock(near):
    near.robot_inventory.toggle_lock("logs")
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": "robot", "fromSlot": 0, "toSlot": 26, "qty": 4})
    assert r["ok"] and near.robot_inventory.slots[26].qty == 4


def test_bulk_give_and_receive_with_matching_and_all_but_one(near):
    box_id = boxes(near)[1]
    box = near.containers[box_id].inventory
    box.slots[0] = Slot("logs", 1)
    r = cmd(near, "inventory:bulk", containerId=box_id, direction="give", matching=True)
    assert r["items"] == {"logs": 4}
    assert near.robot_inventory.count("stone") == 4
    r = cmd(near, "inventory:bulk", containerId=box_id, direction="give", allButOne=True)
    assert near.robot_inventory.count("stone") == 1 and near.robot_inventory.count("planks") == 1
    r = cmd(near, "inventory:bulk", containerId=box_id, direction="receive", matching=True)
    assert near.robot_inventory.count("stone") == 4 and near.robot_inventory.count("logs") == 0
    assert box.count("logs") == 5  # LuxBot holds no logs, so matching left them
    cmd(near, "inventory:bulk", containerId=box_id, direction="receive")
    assert box.is_empty()


def test_container_lock_protects_its_last_unit(near):
    box_id = boxes(near)[0]
    cmd(near, "inventory:bulk", containerId=box_id, direction="give")
    r = cmd(near, "inventory:lock", inventoryId=box_id, item="logs")
    assert r["ok"] and r["locked"]
    cmd(near, "inventory:bulk", containerId=box_id, direction="receive")
    assert near.containers[box_id].inventory.count("logs") == 1


def test_container_name_colour_and_filter(near):
    box_id = boxes(near)[0]
    r = cmd(near, "storage:configure", containerId=box_id, name="  Wood\nstore  ", color="red", filter=["logs", "nope"])
    box = near.containers[box_id]
    assert r["ok"] and box.name == "Woodstore" and box.color == "red"
    assert box.inventory.player_filter == {"logs"}
    assert not cmd(near, "storage:configure", containerId=box_id, color="pink")["ok"]
    r = cmd(near, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 1, "qty": 4})
    assert not r["ok"] and "does not accept" in r["notice"]
    r = cmd(near, "inventory:bulk", containerId=box_id, direction="give")
    assert r["items"] == {"logs": 4}
    near.containers[box_id].inventory.set_player_filter(["stone"])
    r = cmd(near, "inventory:bulk", containerId=box_id, direction="receive")
    assert r["items"] == {"logs": 4}  # withdrawal still allowed after the filter changed


def test_drop_and_collect_partial_stacks(near):
    total = dict(near.materials)
    r = cmd(near, "inventory:drop", fromSlot=0, qty=4, tx=NEAR_BOXES[0] + 1, ty=NEAR_BOXES[1])
    assert r["ok"] and r["tx"] == NEAR_BOXES[0] + 1
    assert near.materials == total
    pile_id = next(iter(near.piles))
    robot = near.robot_inventory
    robot.slots = [Slot("stone", 100) for _ in range(robot.capacity)]
    robot.slots[3] = Slot("logs", 98)
    total = dict(near.materials)
    r = cmd(near, "inventory:collect", pileId=pile_id)
    assert r["moved"] == 2 and near.piles[pile_id].inventory.count("logs") == 2
    assert near.materials == total
    robot.slots[3] = None
    assert cmd(near, "inventory:collect", pileId=pile_id)["moved"] == 2
    assert pile_id not in near.piles


def test_drop_respects_locks_and_valid_terrain(near):
    near.robot_inventory.toggle_lock("logs")
    r = cmd(near, "inventory:drop", fromSlot=0, qty=4, tx=16, ty=14)  # a rock, not walkable
    assert r["moved"] == 3 and (r["tx"], r["ty"]) == NEAR_BOXES  # placed at LuxBot's feet instead
    assert near.robot_inventory.count("logs") == 1
    pile = next(iter(near.piles.values()))
    assert near.world.is_walkable_tile(pile.tx, pile.ty)


def test_reach_is_enforced(sim):
    put_robot(sim, PLAYER_SPAWN_TILE)
    box_id = boxes(sim)[0]
    r = cmd(sim, "inventory:transfer", **{"from": "robot", "to": box_id, "fromSlot": 0, "qty": 1})
    assert not r["ok"] and "Too far" in r["notice"]
    assert not cmd(sim, "inventory:bulk", containerId=box_id, direction="give")["ok"]
    assert not cmd(sim, "storage:configure", containerId=box_id, name="x")["ok"]
    r = cmd(sim, "inventory:drop", fromSlot=0, qty=1, tx=0, ty=0)  # far away: lands at LuxBot's feet
    assert r["ok"] and (r["tx"], r["ty"]) == PLAYER_SPAWN_TILE


def test_idle_robot_walks_to_a_distant_box_without_a_task(sim):
    box_id = boxes(sim)[0]
    r = cmd(sim, "storage:approach", containerId=box_id)
    assert r["ok"] and r["travelling"]
    assert not sim.has_assigned_work()
    run(sim, 6)
    assert sim._in_reach(sim._container_tile(box_id))
    assert cmd(sim, "storage:approach", containerId=box_id)["inReach"]


def test_storage_never_touches_a_busy_queue(sim):
    tree = nearest(sim, "tree")
    task, _, _ = sim.enqueue_task_with_notice("gather", tree.tx, tree.ty, {"objectId": tree.id, "duration": 60})
    queue = [t.to_dict() for t in [sim.active_task, *sim.pending_tasks]]
    waypoints = list(sim.robot.waypoints)
    r = cmd(sim, "storage:approach", containerId=boxes(sim)[0])
    assert not r["ok"] and "busy" in r["notice"]
    assert [t.to_dict() for t in [sim.active_task, *sim.pending_tasks]] == queue
    assert sim.robot.waypoints == waypoints


def test_crafting_uses_only_what_the_robot_carries(near):
    box_id = boxes(near)[0]
    cmd(near, "inventory:bulk", containerId=box_id, direction="give")  # everything into the box
    assert near.validate_task_enqueue("process", 12, 14, {"recipe": "planks"}) == "Insufficient materials"
    cmd(near, "inventory:bulk", containerId=box_id, direction="receive")
    before = near.materials
    near.robot_inventory.toggle_lock("stone")
    assert not near._consume_materials({"logs": 1, "stone": 4})  # lock keeps a stone: nothing used
    assert near.materials == before
    assert near._consume_materials({"logs": 2})
    assert near.materials["logs"] == before["logs"] - 2


def test_craft_output_that_does_not_fit_drops_at_the_robot(near):
    robot = near.robot_inventory
    robot.slots = [Slot("stone", 100) for _ in range(robot.capacity)]
    robot.slots[0] = Slot("logs", 2)
    dropped = near._give_to_robot("planks", 2)
    assert dropped == 2
    pile = next(iter(near.piles.values()))
    assert pile.inventory.count("planks") == 2 and (pile.tx, pile.ty) == NEAR_BOXES
    assert near.materials["planks"] == 2


def test_global_total_survives_every_operation(near):
    box_ids = boxes(near)
    start = dict(near.materials)
    steps = [
        ("inventory:bulk", dict(containerId=box_ids[0], direction="give")),
        ("inventory:transfer", {"from": box_ids[0], "to": "robot", "fromSlot": 0, "qty": 2}),
        ("inventory:drop", dict(fromSlot=0, qty=1, tx=18, ty=14)),
        ("inventory:bulk", dict(containerId=box_ids[0], direction="receive", allButOne=True)),
        ("inventory:transfer", {"from": "robot", "to": "robot", "fromSlot": 0, "toSlot": 10, "qty": 1}),
        ("inventory:bulk", dict(containerId=box_ids[2], direction="give", matching=False)),
    ]
    for kind, fields in steps:
        cmd(near, kind, **fields)
        assert near.materials == start
    for pid in list(near.piles):
        cmd(near, "inventory:collect", pileId=pid)
    assert near.materials == start
    assert inv.aggregate([near.robot_inventory]) != start  # items really are spread out


def test_inventory_payload_counts_holdings_for_the_browser(near):
    clear_robot(near)
    near.robot_inventory.slots[0] = Slot("logs", 10)
    near.robot_inventory.slots[3] = Slot("logs", 5)
    box = near.containers[boxes(near)[0]].inventory
    box.slots[0] = Slot("logs", 7)
    assert cmd(near, "inventory:drop", fromSlot=0, qty=4, tx=NEAR_BOXES[0] + 1, ty=NEAR_BOXES[1])["ok"]
    payload = near.get_inventory_payload()
    assert payload["inventory"]["totals"] == {"logs": 11}
    rows = {r["item"]: r for r in payload["holdings"]}
    assert rows["logs"] == {"item": "logs", "total": 11 + 7 + 4, "robot": 11, "boxes": 7, "ground": 4}
    assert all(r["total"] > 0 for r in payload["holdings"])
    order = list(inv.ITEM_CATALOG)
    assert [r["item"] for r in payload["holdings"]] == sorted(rows, key=order.index)
    assert sum(r["total"] for r in payload["holdings"]) == sum(near.materials.values())
