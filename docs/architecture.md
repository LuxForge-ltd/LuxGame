# Architecture

LuxGame is one Node process and one Python process behind a single port. The Python
simulation is authoritative: the browser only renders state and sends intents.

```text
browser (React HUD + Phaser canvas)
   |  HTTP  /, /assets/*        WebSocket /ws        HTTP /api/health
   v
server.ts (Node, Express, port 3000)
   |  serves dist/ (production) or Vite middleware (development)
   |  proxies /api/* and upgrades /ws  ->  127.0.0.1:8765
   v
backend/main.py (FastAPI + uvicorn, started and restarted by server.ts)
   |  20 Hz simulation loop, broadcasts state to every connected client
   v
backend/simulation.py, world_map.py, pathfinding.py
```

## Backend (`backend/`)

| Module | Responsibility |
| --- | --- |
| `main.py` | FastAPI app. `GET /api/health`; `/ws` sends `world:init` on connect, then `state:update` every tick and `world:delta` when the world changes. Handles client messages: `move_intent`, `gather:quick`, `task:enqueue`, `task:adjust_duration`, `task:reorder`, `task:cancel`, `task:clear`, `history:clear`, `animal:call`, `ping`. |
| `simulation.py` | `WorldSimulation`: the robot, its instruction queue, gathering yields, crafting and building tasks, activity history, and animal wandering. All gameplay rules live here. |
| `world_map.py` | `LayeredWorld`: a 32 x 26 tile map (16 px tiles) in 32 x 32 chunks with ground, objects, edges and hosted items. Content is data: `RAW_MAP_ROWS`, `OBJECT_METADATA`, `BUILD_CATALOG`, `PLANT_CATALOG`, `HOSTED_ITEM_CATALOG`, `PROCESS_RECIPES`, `ANIMAL_DEFINITIONS`. |
| `pathfinding.py` | A* on walkable tiles with line-of-sight path smoothing, plus nearest walkable and adjacent-tile helpers. |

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

## Frontend (`src/`)

| File | Responsibility |
| --- | --- |
| `main.tsx`, `App.tsx` | React shell: the materials bar, menus, queue and history panels; owns the `WorldSocket`. |
| `game/scenes/MeadowScene.ts` | Phaser scene: tiles, objects, robot and animals, smooth interpolation, camera follow, pinch and wheel zoom, context-sensitive cursors, click and long-press input, placement ghosts, gathering beam effects. |
| `game/pixelArt.ts` | Every sprite, icon and cursor is drawn in code at start-up (no image files): `generateAllPixelAssets`, `registerEntityAnimations`, `buildCssCursorUrls`. |
| `game/net/WorldSocket.ts` | WebSocket client with reconnect back-off and a 15 s ping; uses `wss:` on HTTPS pages, same host. |
| `game/types.ts` | Message and state types shared by the scene and the HUD. |
| `components/CompactTaskQueue.tsx` | The vertically centred queue on the left: countdowns, numbered pending items, hover controls. |
| `components/TaskQueueBar.tsx` | The queue summary bar. |
| `components/ActionMenu.tsx` | Contextual menus: harvest durations, build, place, relocate, inspect. |

## Runtime notes

- `server.ts` restarts the Python process if it exits, and on `SIGINT` or `SIGTERM` stops it and
  exits within 2 s.
- The browser connects to `/ws` on its own origin, so one HTTPS hostname serves the page, the
  API and the WebSocket without mixed content.
- State is in memory and shared by all clients; there is no persistence.
