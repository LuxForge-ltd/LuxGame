"""World storage: containers with their own inventories, and item piles dropped on the ground."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Tuple

from .inventory import Inventory

INTERACTION_RANGE_TILES = 1  # the robot must stand on, or next to (diagonals included), the tile

CONTAINER_COLORS: List[Dict[str, str]] = [
    {"id": "natural", "label": "Natural"},
    {"id": "red", "label": "Red"},
    {"id": "orange", "label": "Orange"},
    {"id": "yellow", "label": "Yellow"},
    {"id": "green", "label": "Green"},
    {"id": "teal", "label": "Teal"},
    {"id": "blue", "label": "Blue"},
    {"id": "purple", "label": "Purple"},
    {"id": "light_grey", "label": "Light grey"},
    {"id": "dark_grey", "label": "Dark grey"},
]
COLOR_IDS = {c["id"] for c in CONTAINER_COLORS}
MAX_NAME_LENGTH = 24

# Test boxes placed in the starting meadow until boxes can be crafted:
# (tile x, tile y, default name, colour, slot capacity)
STARTER_CONTAINERS: List[Tuple[int, int, str, str, int]] = [
    (16, 13, "Storage Box", "natural", 18),
    (17, 13, "Blue Box", "blue", 27),
    (18, 13, "Small Box", "green", 9),
]


@dataclass
class StorageContainer:
    object_id: str
    name: str
    color: str
    inventory: Inventory

    def to_dict(self, tx: int, ty: int) -> Dict[str, Any]:
        return {
            "id": self.object_id,
            "name": self.name,
            "color": self.color,
            "tx": tx,
            "ty": ty,
            "inventory": self.inventory.to_dict(),
        }


@dataclass
class GroundPile:
    """Items lying on a walkable tile: a one-slot inventory, so the same rules apply."""

    inventory: Inventory
    tx: int
    ty: int

    def to_dict(self) -> Dict[str, Any]:
        slot = self.inventory.slots[0]
        return {
            "id": self.inventory.id,
            "item": slot.item if slot else None,
            "qty": slot.qty if slot else 0,
            "tx": self.tx,
            "ty": self.ty,
        }


def clean_name(raw: Any) -> str:
    """A safe container name: printable, single line, trimmed, at most 24 characters."""
    if not isinstance(raw, str):
        return ""
    text = "".join(ch for ch in raw if ch.isprintable()).strip()
    return " ".join(text.split())[:MAX_NAME_LENGTH]
