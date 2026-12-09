"""Unit tests for the shared inventory rules in backend/inventory.py.

Every movement of items in LuxGame goes through these few operations, so these tests pin the
rules once: stacking order, stack limits, capacity, filters, locks, all-but-one, rearranging,
and that nothing is ever created, lost or duplicated.
"""

from __future__ import annotations

import random

import pytest

from backend import inventory as inv
from backend.inventory import ITEM_CATALOG, Inventory, Slot


def make(capacity: int = 27, kind: str = "robot") -> Inventory:
    return Inventory(id=kind, kind=kind, capacity=capacity)


def fill(box: Inventory, layout: dict) -> Inventory:
    for index, (item, qty) in layout.items():
        box.slots[index] = Slot(item, qty)
    return box


def total(*boxes: Inventory) -> dict:
    return inv.aggregate(boxes)


def test_every_item_has_its_own_stack_limit():
    assert all(isinstance(meta["stack"], int) and meta["stack"] > 0 for meta in ITEM_CATALOG.values())
    for basic in ("logs", "stone", "berries", "fibers", "planks", "cut_stone"):
        assert inv.stack_limit(basic) == 100


def test_partial_stacks_fill_before_empty_slots():
    box = fill(make(), {3: ("logs", 50), 5: ("stone", 10)})
    assert inv.insert(box, "logs", 30) == 30
    assert box.slots[3].qty == 80 and box.slots[0] is None


def test_stack_limit_and_capacity_are_respected():
    box = make(capacity=3)
    assert inv.insert(box, "logs", 250) == 250
    assert [s.qty for s in box.slots] == [100, 100, 50]
    assert inv.insert(box, "logs", 80) == 50  # only the room left in the partial stack
    assert inv.insert(box, "stone", 1) == 0  # every slot is taken
    assert box.count("logs") == 300


def test_partial_stack_stays_usable_when_every_slot_is_occupied():
    box = fill(make(capacity=2), {0: ("stone", 100), 1: ("logs", 97)})
    assert box.room_for("logs") == 3
    assert inv.insert(box, "logs", 10) == 3
    assert box.room_for("logs") == 0


def test_transfer_one_and_a_whole_stack():
    robot = fill(make(), {0: ("logs", 40)})
    box = make(9, "storage")
    assert inv.transfer(robot, box, "logs", 1, from_slot=0) == 1
    assert robot.count("logs") == 39 and box.count("logs") == 1
    assert inv.transfer(robot, box, "logs", 39, from_slot=0) == 39
    assert robot.count("logs") == 0 and box.count("logs") == 40
    assert box.slots[0].qty == 40  # merged into the existing partial stack


def test_partial_transfer_keeps_the_rest_at_source():
    robot = fill(make(), {0: ("logs", 100)})
    box = fill(make(1, "storage"), {0: ("logs", 70)})
    assert inv.transfer(robot, box, "logs", 100, from_slot=0) == 30
    assert robot.count("logs") == 70 and box.count("logs") == 100


def test_drop_on_a_chosen_slot_only_fills_that_slot():
    robot = fill(make(), {0: ("logs", 60)})
    box = fill(make(3, "storage"), {1: ("logs", 90)})
    assert inv.transfer(robot, box, "logs", 60, from_slot=0, to_slot=1) == 10
    assert box.slots[1].qty == 100 and box.slots[0] is None and robot.count("logs") == 50
    assert inv.transfer(robot, box, "logs", 50, from_slot=0, to_slot=2) == 50
    assert box.slots[2].qty == 50


def test_rearrange_moves_merges_splits_and_swaps():
    box = fill(make(4), {0: ("logs", 30), 1: ("logs", 90), 2: ("stone", 5)})
    assert inv.rearrange(box, 0, 3, 30) == 30  # move to an empty slot
    assert box.slots[0] is None and box.slots[3].qty == 30
    assert inv.rearrange(box, 3, 1, 30) == 10  # merge up to the stack limit
    assert box.slots[1].qty == 100 and box.slots[3].qty == 20
    assert inv.rearrange(box, 3, 2, 20) == 20  # swap with a different item
    assert box.slots[2].item == "logs" and box.slots[3].item == "stone"
    assert inv.rearrange(box, 1, 0, 50) == 50  # split half into an empty slot
    assert box.slots[0].qty == 50 and box.slots[1].qty == 50
    assert inv.rearrange(box, 0, 3, 10) == 0  # part of a stack cannot land on another item
    assert box.count("logs") == 120 and box.count("stone") == 5


def test_rearranging_is_not_a_withdrawal():
    box = fill(make(3), {0: ("logs", 1)})
    box.toggle_lock("logs")
    assert inv.rearrange(box, 0, 2, 1) == 1
    assert box.slots[2].qty == 1


def test_give_all_and_receive_all():
    robot = fill(make(), {0: ("logs", 30), 1: ("stone", 20), 2: ("berries", 5)})
    box = make(9, "storage")
    moved = inv.transfer_all(robot, box, matching=False, all_but_one=False)
    assert moved == {"logs": 30, "stone": 20, "berries": 5} and robot.is_empty()
    moved = inv.transfer_all(box, robot, matching=False, all_but_one=False)
    assert sum(moved.values()) == 55 and box.is_empty()


def test_matching_moves_only_types_the_destination_already_holds():
    robot = fill(make(), {0: ("logs", 30), 1: ("stone", 20), 2: ("berries", 5)})
    box = fill(make(3, "storage"), {0: ("logs", 95), 1: ("stone", 1)})
    moved = inv.transfer_all(robot, box, matching=True, all_but_one=False)
    assert moved == {"logs": 30, "stone": 20}
    assert box.slots[0].qty == 100 and box.slots[1].qty == 21 and box.slots[2].qty == 25
    assert robot.count("berries") == 5


def test_all_but_one_keeps_one_per_type_across_the_whole_inventory():
    robot = fill(make(), {i: ("logs", 100) for i in range(5)})
    box = make(27, "storage")
    moved = inv.transfer_all(robot, box, matching=False, all_but_one=True)
    assert moved == {"logs": 499} and robot.count("logs") == 1
    assert inv.transfer(robot, box, "logs", 1, all_but_one=True) == 0
    assert inv.transfer(robot, box, "logs", 1, all_but_one=False) == 1


def test_lock_keeps_the_final_unit_for_every_removal():
    robot = fill(make(), {0: ("logs", 300), 1: ("logs", 200)})
    robot.toggle_lock("logs")
    box = make(27, "storage")
    assert inv.transfer(robot, box, "logs", 100, from_slot=0) == 100  # ordinary transfers still work
    moved = inv.transfer_all(robot, box, matching=False, all_but_one=False)
    assert moved == {"logs": 399} and robot.count("logs") == 1
    assert not inv.consume(robot, {"logs": 1})
    assert robot.count("logs") == 1
    robot.toggle_lock("logs")
    assert inv.consume(robot, {"logs": 1}) and robot.count("logs") == 0


def test_locks_belong_to_one_inventory():
    robot = fill(make(), {0: ("logs", 2)})
    box = fill(make(9, "storage"), {0: ("logs", 2)})
    box.toggle_lock("logs")
    assert inv.transfer(robot, box, "logs", 2) == 2
    assert inv.transfer(box, robot, "logs", 10) == 3


def test_filters_respect_the_mandatory_layer_and_allow_withdrawal():
    box = fill(make(9, "storage"), {0: ("logs", 10)})
    robot = fill(make(), {0: ("stone", 10), 1: ("logs", 5)})
    box.set_player_filter(["stone"])
    assert inv.transfer(robot, box, "logs", 5) == 0
    assert inv.transfer(robot, box, "stone", 5, to_slot=4) == 5
    assert inv.transfer(box, robot, "logs", 10) == 10  # withdrawal still works

    quarry = Inventory(id="q", kind="storage", capacity=4, mandatory_filter=frozenset({"stone", "cut_stone"}))
    quarry.set_player_filter(["stone", "logs"])  # cannot widen the mandatory restriction
    assert quarry.player_filter == {"stone"}
    assert not quarry.accepts("logs") and not quarry.accepts("cut_stone") and quarry.accepts("stone")
    quarry.set_player_filter([])
    assert quarry.accepts("cut_stone") and not quarry.accepts("logs")


def test_consume_is_all_or_nothing():
    robot = fill(make(), {0: ("logs", 1), 1: ("stone", 5)})
    assert not inv.consume(robot, {"logs": 2, "stone": 1})
    assert robot.count("logs") == 1 and robot.count("stone") == 5
    assert inv.consume(robot, {"logs": 1, "stone": 1})
    assert robot.count("logs") == 0 and robot.count("stone") == 4


@pytest.mark.parametrize("seed", range(8))
def test_random_operations_never_create_or_lose_items(seed):
    rng = random.Random(seed)
    items = list(ITEM_CATALOG)
    robot = make(27)
    boxes = [make(9, "storage"), make(18, "storage")]
    for item in items:
        inv.insert(robot, item, rng.randint(0, 260))
    boxes[1].set_player_filter(rng.sample(items, 3))
    expected = total(robot, *boxes)
    everything = [robot, *boxes]
    for _ in range(400):
        a, b = rng.sample(everything, 2)
        op = rng.randrange(5)
        abo = rng.random() < 0.3
        if rng.random() < 0.1:
            a.toggle_lock(rng.choice(items))
        if op == 0:
            inv.transfer(a, b, rng.choice(items), rng.randint(1, 150), all_but_one=abo)
        elif op == 1:
            slot = rng.randrange(a.capacity)
            if a.slots[slot] is not None:
                target = rng.choice([None, rng.randrange(b.capacity)])
                inv.transfer(a, b, a.slots[slot].item, rng.randint(1, 120), from_slot=slot, to_slot=target, all_but_one=abo)
        elif op == 2:
            inv.transfer_all(a, b, matching=rng.random() < 0.5, all_but_one=abo)
        elif op == 3:
            inv.rearrange(a, rng.randrange(a.capacity), rng.randrange(a.capacity), rng.randint(1, 120))
        else:
            inv.transfer(a, a, "logs", 5, from_slot=rng.randrange(a.capacity), to_slot=rng.randrange(a.capacity))
        assert total(*everything) == expected
        for box in everything:
            for s in box.slots:
                assert s is None or 0 < s.qty <= inv.stack_limit(s.item)
