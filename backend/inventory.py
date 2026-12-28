"""Physical inventories: slots, stacks and the one set of rules every item movement goes through.

An ``Inventory`` is a fixed row of slots. Each slot is empty or holds one item type up to that
item's stack limit. The robot, storage boxes and dropped piles on the ground are all inventories;
future chests, barrels and machine inputs or outputs can be too.

Every movement of items uses ``insert``, ``take`` or ``transfer`` below, so the rules are
enforced in one place:

- conservation: items are only moved, never created or destroyed (gathering and crafting are
  the only places that add or consume, and they use ``insert`` and ``consume``);
- valid quantities, per-item stack limits and slot capacity;
- filters on the receiving inventory (a mandatory layer that a future specialist store would
  set, and a player layer that can only narrow it);
- item locks and the all-but-one toggle on the giving inventory, both of which keep the last
  unit of an item type across the whole inventory;
- rearranging inside one inventory is not a withdrawal, so locks and all-but-one do not apply.

Each operation works out what it can do first and only then changes anything, so a refused or
partial operation leaves every inventory consistent.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, FrozenSet, Iterable, List, Optional, Set

ITEM_CATALOG: Dict[str, Dict[str, Any]] = {
    "logs": {"label": "Log", "plural": "Logs", "stack": 100},
    "stone": {"label": "Stone", "plural": "Stone", "stack": 100},
    "berries": {"label": "Berry", "plural": "Berries", "stack": 100},
    "fibers": {"label": "Fiber", "plural": "Fibers", "stack": 100},
    "planks": {"label": "Plank", "plural": "Planks", "stack": 100},
    "cut_stone": {"label": "Cut Stone", "plural": "Cut Stone", "stack": 100},
    "berry_press": {"label": "Berry Jam", "plural": "Berry Jam", "stack": 20},
}

ROBOT_SLOTS = 27


def stack_limit(item: str) -> int:
    return int(ITEM_CATALOG[item]["stack"])


def is_item(item: Any) -> bool:
    return isinstance(item, str) and item in ITEM_CATALOG


@dataclass
class Slot:
    item: str
    qty: int


@dataclass
class Inventory:
    id: str
    kind: str  # robot | storage | ground
    capacity: int
    slots: List[Optional[Slot]] = field(default_factory=list)
    locks: Set[str] = field(default_factory=set)
    mandatory_filter: Optional[FrozenSet[str]] = None  # None = no inherent restriction
    player_filter: Set[str] = field(default_factory=set)  # empty = accept everything allowed

    def __post_init__(self) -> None:
        if not self.slots:
            self.slots = [None] * self.capacity

    # ---- reading -------------------------------------------------------------------------
    def count(self, item: str) -> int:
        return sum(s.qty for s in self.slots if s is not None and s.item == item)

    def totals(self) -> Dict[str, int]:
        out: Dict[str, int] = {}
        for s in self.slots:
            if s is not None:
                out[s.item] = out.get(s.item, 0) + s.qty
        return out

    def item_types(self) -> List[str]:
        """Item types in slot order, each once."""
        seen: List[str] = []
        for s in self.slots:
            if s is not None and s.item not in seen:
                seen.append(s.item)
        return seen

    def is_empty(self) -> bool:
        return all(s is None for s in self.slots)

    def accepts(self, item: str) -> bool:
        if not is_item(item):
            return False
        if self.mandatory_filter is not None and item not in self.mandatory_filter:
            return False
        if self.player_filter and item not in self.player_filter:
            return False
        return True

    def room_for(self, item: str) -> int:
        """How many more units of ``item`` fit, counting partial stacks and empty slots."""
        if not self.accepts(item):
            return 0
        limit = stack_limit(item)
        room = 0
        for s in self.slots:
            if s is None:
                room += limit
            elif s.item == item:
                room += max(0, limit - s.qty)
        return room

    def removable(self, item: str, all_but_one: bool = False) -> int:
        """How many units may leave: a lock or all-but-one keeps the last unit of the type."""
        total = self.count(item)
        keep = 1 if (item in self.locks or all_but_one) and total > 0 else 0
        return max(0, total - keep)

    # ---- player settings -----------------------------------------------------------------
    def toggle_lock(self, item: str) -> bool:
        if not is_item(item):
            return False
        if item in self.locks:
            self.locks.discard(item)
        else:
            self.locks.add(item)
        return True

    def set_player_filter(self, items: Iterable[str]) -> None:
        chosen = {i for i in items if is_item(i)}
        if self.mandatory_filter is not None:
            chosen &= set(self.mandatory_filter)
        self.player_filter = chosen

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "capacity": self.capacity,
            "slots": [None if s is None else {"item": s.item, "qty": s.qty} for s in self.slots],
            "totals": self.totals(),
            "locks": sorted(self.locks),
            "mandatoryFilter": sorted(self.mandatory_filter) if self.mandatory_filter is not None else None,
            "playerFilter": sorted(self.player_filter),
        }


def _valid_slot(inv: Inventory, index: Any) -> bool:
    return isinstance(index, int) and not isinstance(index, bool) and 0 <= index < inv.capacity


# ---- the shared primitives -------------------------------------------------------------------
def insert(inv: Inventory, item: str, qty: int, slot: Optional[int] = None) -> int:
    """Add up to ``qty`` units and return how many went in.

    With ``slot`` the units go only into that slot (empty, or holding the same item).
    Otherwise partial stacks of the item fill first, in slot order, then empty slots.
    The filter is always checked; the caller owns where the units came from.
    """
    if qty <= 0 or not inv.accepts(item):
        return 0
    limit = stack_limit(item)
    if slot is not None:
        if not _valid_slot(inv, slot):
            return 0
        current = inv.slots[slot]
        if current is None:
            n = min(qty, limit)
            inv.slots[slot] = Slot(item, n)
            return n
        if current.item != item:
            return 0
        n = min(qty, max(0, limit - current.qty))
        current.qty += n
        return n

    left = qty
    for s in inv.slots:
        if left <= 0:
            break
        if s is not None and s.item == item and s.qty < limit:
            n = min(left, limit - s.qty)
            s.qty += n
            left -= n
    for i, s in enumerate(inv.slots):
        if left <= 0:
            break
        if s is None:
            n = min(left, limit)
            inv.slots[i] = Slot(item, n)
            left -= n
    return qty - left


def _remove_units(inv: Inventory, item: str, qty: int, slot: Optional[int] = None) -> int:
    """Remove units without any lock checks (callers check first). Returns units removed."""
    left = qty
    order: List[int] = []
    if slot is not None:
        order.append(slot)
    # Otherwise drain the smallest stacks from the end first, keeping full stacks together.
    rest = [i for i, s in enumerate(inv.slots) if s is not None and s.item == item and i != slot]
    rest.sort(key=lambda i: (inv.slots[i].qty, -i))  # type: ignore[union-attr]
    order.extend(rest)
    for i in order:
        if left <= 0:
            break
        s = inv.slots[i]
        if s is None or s.item != item:
            continue
        n = min(left, s.qty)
        s.qty -= n
        left -= n
        if s.qty == 0:
            inv.slots[i] = None
    return qty - left


def take_limit(inv: Inventory, item: str, qty: int, slot: Optional[int], all_but_one: bool) -> int:
    """How many units of ``item`` may leave ``inv`` (from ``slot`` if given), at most ``qty``."""
    available = inv.removable(item, all_but_one)
    if slot is not None:
        s = inv.slots[slot] if _valid_slot(inv, slot) else None
        if s is None or s.item != item:
            return 0
        available = min(available, s.qty)
    return max(0, min(qty, available))


def transfer(
    src: Inventory,
    dst: Inventory,
    item: str,
    qty: int,
    from_slot: Optional[int] = None,
    to_slot: Optional[int] = None,
    all_but_one: bool = False,
) -> int:
    """Move up to ``qty`` units of ``item`` from ``src`` to ``dst``; return how many moved.

    Between two inventories the giver's locks and all-but-one keep its last unit, and the
    receiver's filter, stack limits and free space decide how many it accepts. Whatever does
    not fit stays where it was.
    """
    if src is dst:
        return rearrange(src, from_slot, to_slot, qty) if from_slot is not None and to_slot is not None else 0
    if not is_item(item) or qty <= 0:
        return 0
    n = take_limit(src, item, qty, from_slot, all_but_one)
    if n <= 0:
        return 0
    if to_slot is not None:
        if not _valid_slot(dst, to_slot):
            return 0
        target = dst.slots[to_slot]
        if target is None:
            room = stack_limit(item) if dst.accepts(item) else 0
        elif target.item == item:
            room = max(0, stack_limit(item) - target.qty) if dst.accepts(item) else 0
        else:
            to_slot = None  # occupied by another item: let the receiver place it
            room = dst.room_for(item)
    else:
        room = dst.room_for(item)
    n = min(n, room)
    if n <= 0:
        return 0
    removed = _remove_units(src, item, n, from_slot)
    added = insert(dst, item, removed, to_slot)
    assert added == removed, "inventory transfer lost items"
    return added


def rearrange(inv: Inventory, from_slot: Any, to_slot: Any, qty: int) -> int:
    """Move units between slots of one inventory: move, merge, split or swap.

    This is not a withdrawal, so locks and all-but-one do not apply. Returns units moved
    (a swap counts the stack that was dragged).
    """
    if not (_valid_slot(inv, from_slot) and _valid_slot(inv, to_slot)) or from_slot == to_slot:
        return 0
    src = inv.slots[from_slot]
    if src is None or qty <= 0:
        return 0
    qty = min(qty, src.qty)
    dst = inv.slots[to_slot]
    if dst is None:
        inv.slots[to_slot] = Slot(src.item, qty)
        src.qty -= qty
        if src.qty == 0:
            inv.slots[from_slot] = None
        return qty
    if dst.item == src.item:
        n = min(qty, max(0, stack_limit(src.item) - dst.qty))
        dst.qty += n
        src.qty -= n
        if src.qty == 0:
            inv.slots[from_slot] = None
        return n
    if qty == src.qty:
        inv.slots[from_slot], inv.slots[to_slot] = dst, src
        return qty
    return 0  # part of a stack cannot land on a different item


def transfer_all(src: Inventory, dst: Inventory, matching: bool, all_but_one: bool) -> Dict[str, int]:
    """Give everything (or only item types the receiver already holds). Returns moved per item."""
    wanted = src.item_types()
    if matching:
        wanted = [i for i in wanted if dst.count(i) > 0]
    moved: Dict[str, int] = {}
    for item in wanted:
        n = transfer(src, dst, item, src.count(item), all_but_one=all_but_one)
        if n:
            moved[item] = n
    return moved


def has_available(inv: Inventory, cost: Dict[str, int]) -> bool:
    """Whether ``inv`` can give every unit of ``cost`` without breaking a lock."""
    return all(is_item(k) and v >= 0 and inv.removable(k) >= v for k, v in cost.items())


def consume(inv: Inventory, cost: Dict[str, int]) -> bool:
    """Use up ``cost`` (building, crafting). All or nothing: checks every input first."""
    if not has_available(inv, cost):
        return False
    for item, n in cost.items():
        if n > 0:
            _remove_units(inv, item, n)
    return True


def aggregate(inventories: Iterable[Inventory]) -> Dict[str, int]:
    """Totals per item across inventories, with every known item present (read-only view)."""
    out = {item: 0 for item in ITEM_CATALOG}
    for inv in inventories:
        for item, n in inv.totals().items():
            out[item] = out.get(item, 0) + n
    return out
