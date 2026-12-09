# Architecture

LuxGame runs as two services: the **game** (a Node server that serves the browser game) and the
**API** (the Python simulation). The simulation is authoritative: the browser only renders state
and sends intents. The browser talks to one origin; the game service passes `/api/*` and the `/ws`
WebSocket on to the API, which has no public address.

```text
browser (React HUD + Phaser canvas)
   |  HTTP  /, /assets/*        WebSocket /ws        HTTP /api/*
   v
game: server.ts (Node, Express, PORT)            health: /healthz (game only)
   |  serves dist/ (production) or Vite middleware (development)
   |  proxies /api/* and upgrades /ws  ->  API_URL
   v
api: backend/main.py (FastAPI + uvicorn, PORT)   health: /api/health
   |  20 Hz simulation loop, broadcasts state to every connected client
   v
backend/simulation.py, world_map.py, pathfinding.py, inventory.py, storage.py
   |  observer calls (never blocking)
   v
backend/stats/  memory buffer -> disk spool (/data) -> PostgreSQL 17 (private)
```

| Where | Game | API |
| --- | --- | --- |
| LuxRail | service `luxgame`, `Dockerfile.game`, `luxrail.json`, domain `luxgame.luxforge.dev` | service `api`, `Dockerfile.api`, `luxrail.api.json`, private name `api.internal:8080`, one singleton replica |
| `compose.yaml` | `game`, published on `localhost:3000` | `api`, reachable only as `http://api:8080` |
| `npm run dev` | the Node server on port 3000 | started by `server.ts` on `127.0.0.1:8765` when `API_URL` is not set |

Each service has watch paths, so a change to the frontend never rebuilds or restarts the API and
the world it holds; a change under `backend/` never rebuilds the game. `tests/test_deploy_config.py`
pins this.

## Backend (`backend/`)

| Module | Responsibility |
| --- | --- |
| `main.py` | FastAPI app. `GET /api/health`; `/ws` sends `world:init` on connect, then `state:update` every tick and `world:delta` when the world changes. Handles client messages: `move_intent`, `gather:quick`, `task:enqueue`, `task:adjust_duration`, `task:reorder`, `task:cancel`, `task:clear`, `history:clear`, `animal:call`, `ping`, and the inventory messages listed below. |
| `simulation.py` | `WorldSimulation`: the robot, its instruction queue, gathering yields, crafting and building tasks, activity history, and animal wandering. All gameplay rules live here. |
| `world_map.py` | `LayeredWorld`: a 32 x 26 tile map (16 px tiles) in 32 x 32 chunks with ground, objects, edges and hosted items. Content is data: `RAW_MAP_ROWS`, `OBJECT_METADATA`, `BUILD_CATALOG`, `PLANT_CATALOG`, `HOSTED_ITEM_CATALOG`, `PROCESS_RECIPES`, `ANIMAL_DEFINITIONS`. |
| `inventory.py` | The shared slot inventory used by LuxBot, storage boxes and dropped piles: item catalogue and stack limits, insert (partial stacks first), transfer, rearrange, bulk transfer, consume, locks, filters and aggregation. Every operation checks before it changes anything, so a refused or partial move never loses or duplicates items. |
| `storage.py` | Storage boxes (name, one of ten colours, filter, own inventory) and ground piles; the starter boxes and the interaction range. |
| `pathfinding.py` | A* on walkable tiles with line-of-sight path smoothing, plus nearest walkable and adjacent-tile helpers. |
| `stats/` | Game statistics into PostgreSQL: the recorder fed by the simulation's observer calls, sessions and engagement from `client:hello` and `client:heartbeat`, the memory buffer, disk spool and replay, derived statistics and retention, the Foundry migration runner. See [statistics.md](statistics.md). |

### Robot instruction rules

| Rule | Where |
| --- | --- |
| A left click on a resource queues 5 s of gathering; more clicks on the same resource add 5 s, up to 60 s | `enqueue_quick_gather`, `QUICK_GATHER_STEP_SEC`, `QUICK_GATHER_MAX_SEC` |
| The context menu sets longer durations (+10 s, +1 m, +10 m, +1 h) | `enqueue_task_with_notice` |
| Instructions run one after another; the whole queue holds at most 24 h of work | `MAX_QUEUE_CAPACITY_SEC`, `_advance_queue` |
| Queue items can be cancelled, reordered and adjusted by 10 s; reaching 0 s removes or finishes them | `cancel_task`, `reorder_pending_task`, `adjust_task_duration` |
| Manual movement works only while the queue is empty | `start_manual_move`, and `main.py` ignores `move_intent` while work is assigned |
| Finished work is written to the activity history (up to 100 entries) | `_record_activity_history` |

These rules are covered by `tests/test_robot_tasks.py`.

### Physical inventory and storage

Items exist only in physical places: LuxBot's 27 slots, a storage box, or a pile on the ground.
`WorldSimulation.materials` is a read-only total of those places and is never stored.

| Rule | Where |
| --- | --- |
| Each item has a stack limit (100 for basic resources); new items fill partial stacks first, then empty slots | `ITEM_CATALOG`, `inventory.insert` |
| Gathering puts yields into LuxBot's inventory; when it is full the instruction ends early, records what was gathered with "Inventory full." and the queue moves on | `_finish_gather_inventory_full` |
| Building and crafting take inputs only from LuxBot's inventory, check every input first, and drop outputs that do not fit at LuxBot's feet | `_has_materials`, `_consume_materials`, `_give_to_robot` |
| Storage, drops and pick-ups need LuxBot within one tile (`INTERACTION_RANGE_TILES`); opening a box from afar walks an idle LuxBot there and never touches a busy queue | `storage:approach` |
| Locks keep the last unit of an item in one inventory; all-but-one keeps one of each type in the source; neither applies when rearranging within one inventory | `Inventory.removable`, `inventory.rearrange` |
| A box filter limits what can be put in, never what can be taken out; a mandatory filter layer is reserved for specialist containers | `Inventory.accepts` |

Client messages, each answered with `inventory:result` (`ok`, `moved`, `notice`) and followed by a
`world:delta`: `inventory:transfer`, `inventory:bulk`, `inventory:lock`, `inventory:drop`,
`inventory:collect`, `storage:configure`, `storage:approach`. `world:init` and `world:delta`
carry `inventory`, `containers` and `piles`. Split is held only in the browser: placing a split
sends one transfer, which the server clamps to what is in the source slot then, so closing the
window or losing the connection cannot lose items. Covered by `tests/test_inventory.py` and
`tests/test_storage.py`.

## Frontend (`src/`)

| File | Responsibility |
| --- | --- |
| `main.tsx`, `App.tsx` | React shell: navigation, menus, queue and history panels, inventory state; owns the `WorldSocket`. |
| `components/MainNav.tsx` | The three pixel buttons: main menu (Save, Load and Settings shown as not yet available; Help), LuxBot's inventory, and the global overview. |
| `components/inventory/InventoryWindows.tsx` | LuxBot, storage and global inventory windows: click, right-click, drag and touch-hold transfers, split, all-but-one and lock modes, bulk buttons, box name, colour and filter, drops onto the world. |
| `pixel.css`, `game/itemArt.ts` | The shared pixel frame, button and slot styles (Pixelify Sans, bundled), and the item, interface and storage-box pixel art. |
| `game/scenes/MeadowScene.ts` | Phaser scene: tiles, objects, robot and animals, smooth interpolation, camera follow, pinch and wheel zoom, context-sensitive cursors, click and long-press input, placement ghosts, gathering beam effects. |
| `game/pixelArt.ts` | Every sprite, icon and cursor is drawn in code at start-up (no image files): `generateAllPixelAssets`, `registerEntityAnimations`, `buildCssCursorUrls`. |
| `game/net/WorldSocket.ts` | WebSocket client with reconnect back-off and a 15 s ping; uses `wss:` on HTTPS pages, same host. |
| `game/net/presence.ts` | The statistics hello and 30 s engagement heartbeat: anonymous browser and tab ids, visibility, time since the last input. |
| `game/types.ts` | Message and state types shared by the scene and the HUD. |
| `components/CompactTaskQueue.tsx` | The vertically centred queue on the left: countdowns, numbered pending items, hover controls. |
| `components/TaskQueueBar.tsx` | The queue summary bar. |
| `components/ActionMenu.tsx` | Contextual menus: harvest durations, build, place, relocate, inspect. |

## Runtime notes

- With `API_URL` set (game image, LuxRail, compose) `server.ts` only proxies; the game image has no
  Python and refuses to start without `API_URL`. Without it (`npm run dev`) `server.ts` starts the
  Python process itself, restarts it if it exits, and stops it on `SIGINT` or `SIGTERM`. Either
  way it exits within 2 s.
- When the API is down the page still loads; `/api/*` answers 502 and the WebSocket client keeps
  reconnecting with back-off. When the game restarts, open pages reconnect to the same world.
- The browser connects to `/ws` on its own origin, so one HTTPS hostname serves the page, the
  API and the WebSocket without mixed content.
- State is in the API's memory and shared by all clients; there is no persistence. Redeploying the
  API resets the world; redeploying the game does not.
- Statistics run beside the simulation and can never stop it: without database settings they are
  off, and when PostgreSQL is down records wait on the API's volume (see [statistics.md](statistics.md)).
