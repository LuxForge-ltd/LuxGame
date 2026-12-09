"""Chunk-capable, 7-sublayer world architecture preserving the authored starting region."""

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

TILE_SIZE = 16
CHUNK_SIZE = 32  # Configurable 32x32 tile chunks

# Authored starting region dimensions inside chunk (0, 0)
STARTING_WIDTH = 32
STARTING_HEIGHT = 26

# Backwards-compatible aliases
MAP_WIDTH = STARTING_WIDTH
MAP_HEIGHT = STARTING_HEIGHT

# Signed coordinate active bounds for Phase 1 starting region
ACTIVE_BOUNDS = {
    "min_tx": 0,
    "max_tx": STARTING_WIDTH - 1,
    "min_ty": 0,
    "max_ty": STARTING_HEIGHT - 1,
}

WORLD_SUBLAYERS = (
    "biome",
    "ground",
    "farm_flowers",
    "manufactured",
    "edge",
    "item_host",
    "item_actual",
)

INFRASTRUCTURE_LAYERS = (
    "world",
    "energy",
    "water",
    "gas",
    "data",
    "transportation",
)

EDGE_SIDES = ("n", "e", "s", "w")

# Ground terrain types
GROUND_TYPES = {"grass", "flower_grass", "tall_grass", "path", "water", "mud", "sand"}

# Non-walkable ground unless bridged by manufactured layer
WATER_GROUNDS = {"water"}

# Solid object kinds per upper layer
SOLID_BIOME_KINDS = {"tree", "rock", "berry_bush"}
SOLID_MANUFACTURED_KINDS = {"workbench", "stone_lantern", "storage_box"}
WALKABLE_MANUFACTURED_KINDS = {"stone_paving", "wood_bridge", "wood_deck"}
SOLID_HOST_KINDS = {"wood_table", "garden_bench", "display_shelf"}
SOLID_EDGE_KINDS = {"wood_fence", "stone_wall"}  # wood_gate is passable

# Original hand-authored 32x26 starting meadow map preserved verbatim
RAW_MAP_ROWS: List[str] = [
    "TTTTT..T..TTTTT.TTTT..TTTT.TTTTT",
    "T..B........T....B......T......T",
    "T....,,..T....R.....T.....,....T",
    "T..,.......===.........B....T..T",
    "T..T..B...=====...R..~~~.......T",
    "T.........=...=.....~~~~~..B...T",
    "T...R....==...==...~~~~~~......T",
    "T.......===...===...~~~~~...T..T",
    "T..B....==.....==....~~~.......T",
    "T.......=.......==.........R...T",
    "T..\"\"\"..=..,,,...===...........T",
    "T.\"\"\"\"\"\"=........====..B....,..T",
    "T.\"\"\"\"\"\"=...T.......====.......T",
    "T..\"\"\"..=............====..T...T",
    "T.......======..R......===.....T",
    "T..,..=========.........===....T",
    "T....===....====...\"\"\"...==..B.T",
    "T...==...B....====\"\"\"\"\"\"..=....T",
    "T..==..\"\"\"......==\"\"\"\"\"\"..=.,..T",
    "T..=...\"\"\"\"\"..R..=\"\"\"\"\"...=....T",
    "T..=...\"\"\"\"\"......=\"\"\"...==....T",
    "T..B....\"\"\"...T...==....==..R..T",
    "T................===...==......T",
    "T...,...T...B....=======....T..T",
    "T...................B..........T",
    "TTTTT.TTTT..TTTTT..TTTTT.TTTTTTT",
]

RAW_GROUND_CHAR: Dict[str, str] = {
    ".": "grass",
    ",": "flower_grass",
    '"': "tall_grass",
    "=": "path",
    "~": "water",
    "T": "grass",
    "B": "grass",
    "R": "grass",
}

RAW_BIOME_CHAR: Dict[str, Optional[str]] = {
    "T": "tree",
    "B": "berry_bush",
    "R": "rock",
}


def tile_to_chunk(tx: int, ty: int) -> Tuple[int, int, int, int]:
    """Map signed world tile (tx, ty) to (chunk_x, chunk_y, local_x, local_y)."""
    cx = math.floor(tx / CHUNK_SIZE)
    cy = math.floor(ty / CHUNK_SIZE)
    lx = tx - cx * CHUNK_SIZE
    ly = ty - cy * CHUNK_SIZE
    return cx, cy, lx, ly


def tile_center_px(tx: int, ty: int) -> Tuple[float, float]:
    return (tx * TILE_SIZE + TILE_SIZE / 2.0, ty * TILE_SIZE + TILE_SIZE / 2.0)


def px_to_tile(x: float, y: float) -> Tuple[int, int]:
    tx = max(ACTIVE_BOUNDS["min_tx"], min(ACTIVE_BOUNDS["max_tx"], math.floor(x / TILE_SIZE)))
    ty = max(ACTIVE_BOUNDS["min_ty"], min(ACTIVE_BOUNDS["max_ty"], math.floor(y / TILE_SIZE)))
    return (tx, ty)


@dataclass
class WorldObject:
    id: str
    kind: str
    layer: str  # One of WORLD_SUBLAYERS (except "ground")
    tx: int
    ty: int
    footprint_w: int = 1
    footprint_h: int = 1
    edge_side: Optional[str] = None  # For "edge" layer: 'n', 'e', 's', 'w'
    host_id: Optional[str] = None  # For "item_actual" layer hosted on "item_host"
    attach_x: float = 0.0  # Local offset in pixels relative to host anchor
    attach_y: float = 0.0
    label: str = ""
    description: str = ""

    def occupies_tile(self, qx: int, qy: int) -> bool:
        return self.tx <= qx < self.tx + self.footprint_w and self.ty <= qy < self.ty + self.footprint_h

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "layer": self.layer,
            "tx": self.tx,
            "ty": self.ty,
            "footprintW": self.footprint_w,
            "footprintH": self.footprint_h,
            "edgeSide": self.edge_side,
            "hostId": self.host_id,
            "attachX": self.attach_x,
            "attachY": self.attach_y,
            "label": self.label,
            "description": self.description,
        }


OBJECT_METADATA: Dict[str, Dict[str, Any]] = {
    "tree": {
        "layer": "biome",
        "label": "Woodland Tree",
        "description": "Tall leafy oak. Yields fallen limbs and logs sustainably without depletion.",
        "yield": ("logs", 1),
        "yield_interval": 1.25,
        "relocatable": True,
        "removable": False,
    },
    "rock": {
        "layer": "biome",
        "label": "Mossy Boulder",
        "description": "Weathered granite boulder. Source of renewable rough stone.",
        "yield": ("stone", 1),
        "yield_interval": 1.6,
        "relocatable": True,
        "removable": False,
    },
    "berry_bush": {
        "layer": "biome",
        "label": "Berry Bush",
        "description": "Flowering wild berry shrub. Replenishes sweet meadow berries naturally.",
        "yield": ("berries", 1),
        "yield_interval": 1.0,
        "relocatable": True,
        "removable": False,
    },
    "wildflowers": {
        "layer": "farm_flowers",
        "label": "Wildflower Bed",
        "description": "Bright meadow blossoms cultivated for colour and pollinators.",
        "relocatable": True,
        "removable": True,
    },
    "sun_crop": {
        "layer": "farm_flowers",
        "label": "Sunberry Sprouts",
        "description": "Hardy cultivated greens thriving peacefully in open soil.",
        "yield": ("berries", 1),
        "yield_interval": 1.0,
        "relocatable": True,
        "removable": True,
    },
    "stone_paving": {
        "layer": "manufactured",
        "label": "Stone Paving",
        "description": "Fitted flagstones for tidy workshop walkways.",
        "relocatable": True,
        "removable": True,
    },
    "wood_bridge": {
        "layer": "manufactured",
        "label": "Timber Bridge",
        "description": "Sturdy plank bridge spanning pond water cleanly.",
        "relocatable": True,
        "removable": True,
    },
    "workbench": {
        "layer": "manufactured",
        "label": "LuxForge Workbench",
        "description": "Compact gravitational crafting bench for refining logs, stone, and berries.",
        "relocatable": True,
        "removable": True,
    },
    "storage_box": {
        "layer": "manufactured",
        "label": "Storage Box",
        "description": "Sturdy timber box with its own inventory. LuxBot must stand beside it to load or unload.",
        "relocatable": True,
        "removable": False,
        "storage": True,
    },
    "stone_lantern": {
        "layer": "manufactured",
        "label": "Garden Lantern",
        "description": "Carved stone lantern casting a gentle warm glow across the meadow.",
        "relocatable": True,
        "removable": True,
    },
    "wood_fence": {
        "layer": "edge",
        "label": "Timber Fence",
        "description": "Border rail positioned along tile edges to frame paths or gardens.",
        "relocatable": True,
        "removable": True,
    },
    "wood_gate": {
        "layer": "edge",
        "label": "Garden Gate",
        "description": "Passable timber gate placed along a tile boundary.",
        "relocatable": True,
        "removable": True,
    },
    "wood_table": {
        "layer": "item_host",
        "label": "Meadow Table",
        "description": "Small wooden table capable of hosting cups, blooms, and ornaments.",
        "relocatable": True,
        "removable": True,
    },
    "ceramic_cup": {
        "layer": "item_actual",
        "label": "Ceramic Teacup",
        "description": "Warm stoneware cup resting neatly on a host surface.",
        "relocatable": True,
        "removable": True,
    },
    "potted_bloom": {
        "layer": "item_actual",
        "label": "Potted Bloom",
        "description": "Tiny terracotta pot with a cheerful yellow blossom.",
        "relocatable": True,
        "removable": True,
    },
}

GROUND_HARVEST_METADATA: Dict[str, Dict[str, Any]] = {
    "tall_grass": {
        "kind": "tall_grass",
        "label": "Tall Grass",
        "description": "Thick meadow grass blades. Trimming gathers soft plant fibers sustainably.",
        "yield": ("fibers", 1),
        "yield_interval": 1.25,
    },
}


BUILD_CATALOG: List[Dict[str, Any]] = [
    {
        "kind": "stone_paving",
        "layer": "manufactured",
        "label": "Stone Paving",
        "cost": {"stone": 1},
        "complexity": 1.0,
        "target": "ground",
    },
    {
        "kind": "wood_bridge",
        "layer": "manufactured",
        "label": "Wood Bridge",
        "cost": {"planks": 2},
        "complexity": 1.5,
        "target": "water",
    },
    {
        "kind": "workbench",
        "layer": "manufactured",
        "label": "Workbench",
        "cost": {"logs": 2, "stone": 1},
        "complexity": 1.8,
        "target": "ground",
    },
    {
        "kind": "stone_lantern",
        "layer": "manufactured",
        "label": "Lantern",
        "cost": {"cut_stone": 1},
        "complexity": 1.3,
        "target": "ground",
    },
    {
        "kind": "wood_table",
        "layer": "item_host",
        "label": "Wood Table",
        "cost": {"planks": 2},
        "complexity": 1.3,
        "target": "ground",
    },
    {
        "kind": "wood_fence",
        "layer": "edge",
        "label": "Wood Fence",
        "cost": {"planks": 1},
        "complexity": 1.0,
        "target": "ground",
    },
    {
        "kind": "wood_gate",
        "layer": "edge",
        "label": "Wood Gate",
        "cost": {"planks": 1, "logs": 1},
        "complexity": 1.2,
        "target": "ground",
    },
]

PLANT_CATALOG: List[Dict[str, Any]] = [
    {
        "kind": "wildflowers",
        "layer": "farm_flowers",
        "label": "Wildflowers",
        "cost": {"berries": 1},
        "complexity": 0.9,
        "target": "soil",
    },
    {
        "kind": "sun_crop",
        "layer": "farm_flowers",
        "label": "Sunberry Crop",
        "cost": {"berries": 1},
        "complexity": 1.1,
        "target": "soil",
    },
]

HOSTED_ITEM_CATALOG: List[Dict[str, Any]] = [
    {
        "kind": "ceramic_cup",
        "layer": "item_actual",
        "label": "Ceramic Cup",
        "cost": {"cut_stone": 1},
        "complexity": 0.8,
    },
    {
        "kind": "potted_bloom",
        "layer": "item_actual",
        "label": "Potted Bloom",
        "cost": {"berries": 1, "stone": 1},
        "complexity": 0.9,
    },
]

PROCESS_RECIPES: List[Dict[str, Any]] = [
    {
        "recipe": "planks",
        "label": "Mill Planks",
        "input": {"logs": 2},
        "output": {"planks": 2},
        "complexity": 1.4,
    },
    {
        "recipe": "cut_stone",
        "label": "Shape Cut Stone",
        "input": {"stone": 2},
        "output": {"cut_stone": 2},
        "complexity": 1.6,
    },
    {
        "recipe": "berry_press",
        "label": "Press Berry Jam",
        "input": {"berries": 2},
        "output": {"berry_press": 1},
        "complexity": 1.2,
    },
]


@dataclass
class WorldChunk:
    cx: int
    cy: int
    size: int = CHUNK_SIZE
    ground: List[List[str]] = field(default_factory=list)
    generated: bool = False

    def __post_init__(self) -> None:
        if not self.ground:
            self.ground = [["grass" for _ in range(self.size)] for _ in range(self.size)]


class LayeredWorld:
    """Chunk-capable 7-layer world store with signed coordinates."""

    def __init__(self) -> None:
        self.chunk_size = CHUNK_SIZE
        self.chunks: Dict[Tuple[int, int], WorldChunk] = {}
        self.objects: Dict[str, WorldObject] = {}
        self._next_obj_num = 1
        self._init_authored_starting_chunk()

    def _next_id(self, prefix: str) -> str:
        oid = f"{prefix}_{self._next_obj_num}"
        self._next_obj_num += 1
        return oid

    def _init_authored_starting_chunk(self) -> None:
        chunk = WorldChunk(cx=0, cy=0, size=self.chunk_size, generated=False)
        for ty, row in enumerate(RAW_MAP_ROWS):
            assert len(row) == STARTING_WIDTH
            for tx, ch in enumerate(row):
                chunk.ground[ty][tx] = RAW_GROUND_CHAR[ch]
                biome_kind = RAW_BIOME_CHAR.get(ch)
                if biome_kind is not None:
                    meta = OBJECT_METADATA[biome_kind]
                    oid = self._next_id(biome_kind)
                    self.objects[oid] = WorldObject(
                        id=oid,
                        kind=biome_kind,
                        layer="biome",
                        tx=tx,
                        ty=ty,
                        label=meta["label"],
                        description=meta["description"],
                    )
        self.chunks[(0, 0)] = chunk

        # Place one welcoming starter LuxForge workbench & table near the central path
        wb_meta = OBJECT_METADATA["workbench"]
        wb_id = self._next_id("workbench")
        self.objects[wb_id] = WorldObject(
            id=wb_id,
            kind="workbench",
            layer="manufactured",
            tx=12,
            ty=14,
            label=wb_meta["label"],
            description=wb_meta["description"],
        )

        tbl_meta = OBJECT_METADATA["wood_table"]
        tbl_id = self._next_id("wood_table")
        self.objects[tbl_id] = WorldObject(
            id=tbl_id,
            kind="wood_table",
            layer="item_host",
            tx=13,
            ty=14,
            label=tbl_meta["label"],
            description=tbl_meta["description"],
        )

        cup_meta = OBJECT_METADATA["ceramic_cup"]
        cup_id = self._next_id("ceramic_cup")
        self.objects[cup_id] = WorldObject(
            id=cup_id,
            kind="ceramic_cup",
            layer="item_actual",
            tx=13,
            ty=14,
            host_id=tbl_id,
            attach_x=-2.5,
            attach_y=-4.0,
            label=cup_meta["label"],
            description=cup_meta["description"],
        )

        # Test storage boxes near the spawn path, until boxes can be crafted
        from .storage import STARTER_CONTAINERS

        box_meta = OBJECT_METADATA["storage_box"]
        for btx, bty, _name, _color, _cap in STARTER_CONTAINERS:
            box_id = self._next_id("storage_box")
            self.objects[box_id] = WorldObject(
                id=box_id,
                kind="storage_box",
                layer="manufactured",
                tx=btx,
                ty=bty,
                label=box_meta["label"],
                description=box_meta["description"],
            )

    def in_active_bounds(self, tx: int, ty: int) -> bool:
        return (
            ACTIVE_BOUNDS["min_tx"] <= tx <= ACTIVE_BOUNDS["max_tx"]
            and ACTIVE_BOUNDS["min_ty"] <= ty <= ACTIVE_BOUNDS["max_ty"]
        )

    def get_ground(self, tx: int, ty: int) -> str:
        cx, cy, lx, ly = tile_to_chunk(tx, ty)
        chunk = self.chunks.get((cx, cy))
        if chunk is None:
            return "grass"
        return chunk.ground[ly][lx]

    def get_objects_at(self, tx: int, ty: int, layer: Optional[str] = None) -> List[WorldObject]:
        result: List[WorldObject] = []
        for obj in self.objects.values():
            if layer is not None and obj.layer != layer:
                continue
            if obj.occupies_tile(tx, ty):
                result.append(obj)
        return result

    def get_hosted_items(self, host_id: str) -> List[WorldObject]:
        return [obj for obj in self.objects.values() if obj.host_id == host_id]

    def get_top_object_at(self, tx: int, ty: int) -> Optional[WorldObject]:
        """Return highest-layer object at tile (excluding ground)."""
        objs = self.get_objects_at(tx, ty)
        if not objs:
            return None
        priority = {name: idx for idx, name in enumerate(WORLD_SUBLAYERS)}
        objs.sort(key=lambda o: priority.get(o.layer, 0), reverse=True)
        return objs[0]

    def is_walkable_tile(self, tx: int, ty: int) -> bool:
        if not self.in_active_bounds(tx, ty):
            return False

        ground = self.get_ground(tx, ty)
        objs = self.get_objects_at(tx, ty)
        has_bridge = any(o.layer == "manufactured" and o.kind == "wood_bridge" for o in objs)

        if ground in WATER_GROUNDS and not has_bridge:
            return False

        for obj in objs:
            if obj.layer == "biome" and obj.kind in SOLID_BIOME_KINDS:
                return False
            if obj.layer == "manufactured" and obj.kind in SOLID_MANUFACTURED_KINDS:
                return False
            if obj.layer == "item_host" and obj.kind in SOLID_HOST_KINDS:
                return False

        return True

    def can_cross_edge(self, from_tx: int, from_ty: int, to_tx: int, to_ty: int) -> bool:
        """Check whether an edge-layer wall/fence blocks moving between adjacent tiles."""
        dx = to_tx - from_tx
        dy = to_ty - from_ty
        if dx == 0 and dy == 0:
            return True

        # Cardinal edge checks
        def edge_blocked(tx: int, ty: int, side: str) -> bool:
            for obj in self.get_objects_at(tx, ty, layer="edge"):
                if obj.edge_side == side and obj.kind in SOLID_EDGE_KINDS:
                    return True
            return False

        if dx == 1 and dy == 0:
            return not (edge_blocked(from_tx, from_ty, "e") or edge_blocked(to_tx, to_ty, "w"))
        if dx == -1 and dy == 0:
            return not (edge_blocked(from_tx, from_ty, "w") or edge_blocked(to_tx, to_ty, "e"))
        if dx == 0 and dy == 1:
            return not (edge_blocked(from_tx, from_ty, "s") or edge_blocked(to_tx, to_ty, "n"))
        if dx == 0 and dy == -1:
            return not (edge_blocked(from_tx, from_ty, "n") or edge_blocked(to_tx, to_ty, "s"))

        # Diagonal movement requires both orthogonal neighbor steps to be clear of solid edges
        if dx != 0 and dy != 0:
            return (
                self.can_cross_edge(from_tx, from_ty, from_tx + dx, from_ty)
                and self.can_cross_edge(from_tx + dx, from_ty, to_tx, to_ty)
                and self.can_cross_edge(from_tx, from_ty, from_tx, from_ty + dy)
                and self.can_cross_edge(from_tx, from_ty + dy, to_tx, to_ty)
            )
        return True

    def can_place_object(
        self,
        kind: str,
        layer: str,
        tx: int,
        ty: int,
        footprint_w: int = 1,
        footprint_h: int = 1,
        edge_side: Optional[str] = None,
        ignore_object_id: Optional[str] = None,
    ) -> bool:
        for dy in range(footprint_h):
            for dx in range(footprint_w):
                qx, qy = tx + dx, ty + dy
                if not self.in_active_bounds(qx, qy):
                    return False

                ground = self.get_ground(qx, qy)
                existing = [o for o in self.get_objects_at(qx, qy) if o.id != ignore_object_id]

                if kind == "wood_bridge":
                    if ground != "water":
                        return False
                    if any(o.layer == "manufactured" for o in existing):
                        return False
                    continue

                if ground in WATER_GROUNDS:
                    # Only bridge may go directly on unbridged water
                    has_bridge = any(o.kind == "wood_bridge" for o in existing)
                    if not has_bridge:
                        return False

                if layer == "biome":
                    if any(o.layer in {"biome", "manufactured", "item_host"} for o in existing):
                        return False
                elif layer == "farm_flowers":
                    if ground == "water":
                        return False
                    if any(o.layer in {"biome", "farm_flowers", "manufactured", "item_host"} for o in existing):
                        return False
                elif layer == "manufactured":
                    if any(o.layer in {"biome", "manufactured", "item_host"} for o in existing):
                        return False
                elif layer == "edge":
                    side = edge_side or "s"
                    if any(o.layer == "edge" and o.edge_side == side for o in existing):
                        return False
                elif layer == "item_host":
                    if any(o.layer in {"biome", "item_host"} for o in existing):
                        return False
                    if any(o.layer == "manufactured" and o.kind in SOLID_MANUFACTURED_KINDS for o in existing):
                        return False
                elif layer == "item_actual":
                    has_host = any(o.layer == "item_host" for o in existing)
                    if not has_host:
                        return False

        return True

    def add_object(
        self,
        kind: str,
        tx: int,
        ty: int,
        edge_side: Optional[str] = None,
        host_id: Optional[str] = None,
        attach_x: float = 0.0,
        attach_y: float = -4.0,
    ) -> WorldObject:
        meta = OBJECT_METADATA[kind]
        oid = self._next_id(kind)
        obj = WorldObject(
            id=oid,
            kind=kind,
            layer=meta["layer"],
            tx=tx,
            ty=ty,
            edge_side=edge_side,
            host_id=host_id,
            attach_x=attach_x,
            attach_y=attach_y,
            label=meta["label"],
            description=meta["description"],
        )
        self.objects[oid] = obj
        return obj

    def remove_object(self, obj_id: str) -> List[str]:
        """Remove upper-layer object cleanly without touching ground or unrelated objects."""
        obj = self.objects.pop(obj_id, None)
        if obj is None:
            return []
        removed = [obj_id]
        # If removing an item_host, also cleanly remove any items hosted on it
        if obj.layer == "item_host":
            for child in list(self.get_hosted_items(obj_id)):
                self.objects.pop(child.id, None)
                removed.append(child.id)
        return removed

    def relocate_object(self, obj_id: str, dest_tx: int, dest_ty: int) -> List[WorldObject]:
        obj = self.objects.get(obj_id)
        if obj is None:
            return []
        obj.tx = dest_tx
        obj.ty = dest_ty
        updated = [obj]
        if obj.layer == "item_host":
            for child in self.get_hosted_items(obj_id):
                child.tx = dest_tx
                child.ty = dest_ty
                updated.append(child)
        return updated

    def export_ground_rows(self) -> List[List[str]]:
        rows: List[List[str]] = []
        for ty in range(STARTING_HEIGHT):
            rows.append([self.get_ground(tx, ty) for tx in range(STARTING_WIDTH)])
        return rows

    def export_objects(self) -> List[Dict[str, Any]]:
        return [obj.to_dict() for obj in self.objects.values()]


# Player robot spawn tile on central meadow path
PLAYER_SPAWN_TILE: Tuple[int, int] = (14, 15)

# Three animals preserved from Phase 0 with spawn tiles & defined wandering zones
ANIMAL_DEFINITIONS = [
    {
        "id": "animal_maine_coon",
        "species": "maine_coon",
        "name": "Maine Coon",
        "spawn_tile": (7, 17),
        "speed_px": 34.0,
        "home_zone": {"min_tx": 3, "max_tx": 13, "min_ty": 14, "max_ty": 23},
    },
    {
        "id": "animal_rabbit",
        "species": "rabbit",
        "name": "Rabbit",
        "spawn_tile": (22, 18),
        "speed_px": 40.0,
        "home_zone": {"min_tx": 18, "max_tx": 28, "min_ty": 14, "max_ty": 23},
    },
    {
        "id": "animal_bear",
        "species": "bear",
        "name": "Bear",
        "spawn_tile": (11, 6),
        "speed_px": 25.0,
        "home_zone": {"min_tx": 4, "max_tx": 17, "min_ty": 2, "max_ty": 10},
    },
]
