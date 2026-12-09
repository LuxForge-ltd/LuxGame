"""FastAPI application with WebSocket world state broadcasting and robot task queue endpoints."""

import asyncio
import json
import logging
from contextlib import asynccontextmanager, nullcontext
from typing import Set

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from .simulation import TICK_DT, WorldSimulation
from .world_map import px_to_tile, tile_center_px

simulation = WorldSimulation()
connected_clients: Set[WebSocket] = set()


class _NoStats:
    """Stands in when the statistics package cannot load: the game runs exactly as before."""

    enabled = False

    def start(self) -> None: ...
    def stop(self) -> None: ...
    def on_tick(self, *_args) -> None: ...
    def acting(self, _key):
        return nullcontext()
    def client_message(self, _key, msg_type, _msg) -> bool:
        return msg_type in ("client:hello", "client:heartbeat")
    def disconnected(self, *_args) -> None: ...
    def gameplay(self, *_args) -> None: ...
    def health(self) -> dict:
        return {"status": "disabled", "error": "statistics unavailable"}


try:
    from .stats.service import StatsService

    stats = StatsService(simulation)
except Exception:  # noqa: BLE001 - statistics must never stop the game from starting
    logging.getLogger(__name__).exception("statistics unavailable")
    stats = _NoStats()


async def broadcast_text(payload: str) -> None:
    if not connected_clients:
        return
    dead_clients: Set[WebSocket] = set()
    for ws in list(connected_clients):
        try:
            await ws.send_text(payload)
        except Exception:
            dead_clients.add(ws)
    connected_clients.difference_update(dead_clients)


async def simulation_loop() -> None:
    """Authoritative 20Hz simulation loop broadcasting world state and deltas over WebSockets."""
    while True:
        start = asyncio.get_running_loop().time()
        simulation.step(TICK_DT)
        stats.on_tick(asyncio.get_running_loop().time() - start, TICK_DT, len(connected_clients))
        if connected_clients:
            if simulation.world_dirty:
                simulation.world_dirty = False
                await broadcast_text(json.dumps(simulation.get_world_delta_payload()))
            await broadcast_text(json.dumps(simulation.get_state_update_payload()))

        elapsed = asyncio.get_running_loop().time() - start
        await asyncio.sleep(max(0.005, TICK_DT - elapsed))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    stats.start()
    task = asyncio.create_task(simulation_loop())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        # Off the event loop: the final spool flush may touch the disk and the database.
        await asyncio.to_thread(stats.stop)


app = FastAPI(title="LuxGame Simulation Server", lifespan=lifespan)


@app.get("/api/health")
async def health_check():
    return {
        "status": "ok",
        "game": "LuxGame",
        "tick": simulation.tick_count,
        "clients": len(connected_clients),
        "statistics": stats.health(),
    }


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    connected_clients.add(websocket)
    close_code = None
    try:
        await websocket.send_text(json.dumps(simulation.get_world_init_payload()))
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            if not isinstance(msg, dict):
                continue
            msg_type = msg.get("type")
            if stats.client_message(websocket, msg_type, msg):
                continue
            with stats.acting(websocket):
                await handle_message(websocket, msg_type, msg)
    except WebSocketDisconnect as disconnect:
        close_code = disconnect.code
    finally:
        connected_clients.discard(websocket)
        stats.disconnected(websocket, close_code)


async def handle_message(websocket: WebSocket, msg_type, msg: dict) -> None:
    """One game command. The simulation call in each branch runs before any await, so the player
    it is attributed to (stats.acting) cannot be confused with another connection's."""
    if msg_type == "move_intent":
        x = msg.get("x")
        y = msg.get("y")
        if isinstance(x, (int, float)) and isinstance(y, (int, float)):
            if simulation.has_assigned_work():
                return
            tx, ty = px_to_tile(float(x), float(y))
            goal = simulation.start_manual_move(tx, ty)
            if goal is not None:
                rx, ry = tile_center_px(*goal)
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "move:accepted",
                            "targetX": round(rx, 2),
                            "targetY": round(ry, 2),
                            "tx": goal[0],
                            "ty": goal[1],
                        }
                    )
                )
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))
            else:
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "task:rejected",
                            "tx": tx,
                            "ty": ty,
                            "reason": "Unreachable location",
                        }
                    )
                )

    elif msg_type == "gather:quick":
        tx = msg.get("tx")
        ty = msg.get("ty")
        object_id = msg.get("objectId")
        if isinstance(tx, int) and isinstance(ty, int):
            task, notice, capped = simulation.enqueue_quick_gather(
                tx, ty, object_id if isinstance(object_id, str) else None
            )
            if task is None:
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "task:rejected",
                            "tx": tx,
                            "ty": ty,
                            "reason": notice or "Cannot harvest here",
                        }
                    )
                )
            else:
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "task:accepted",
                            "taskId": task.id,
                            "tx": task.tx,
                            "ty": task.ty,
                            "duration": round(task.duration, 2),
                            "remainingDuration": round(task.remaining_duration(), 2),
                            "notice": notice,
                            "capped": capped,
                        }
                    )
                )
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))

    elif msg_type == "task:enqueue":
        task_type = msg.get("taskType")
        tx = msg.get("tx")
        ty = msg.get("ty")
        payload = msg.get("payload")
        if isinstance(task_type, str) and isinstance(tx, int) and isinstance(ty, int):
            data = payload if isinstance(payload, dict) else {}
            task, notice, capped = simulation.enqueue_task_with_notice(task_type, tx, ty, data)
            if task is not None:
                if notice or capped:
                    await websocket.send_text(
                        json.dumps(
                            {
                                "type": "task:accepted",
                                "taskId": task.id,
                                "tx": task.tx,
                                "ty": task.ty,
                                "duration": round(task.duration, 2),
                                "remainingDuration": round(task.remaining_duration(), 2),
                                "notice": notice,
                                "capped": capped,
                            }
                        )
                    )
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))
            else:
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "task:rejected",
                            "tx": tx,
                            "ty": ty,
                            "reason": notice or "Could not route to target",
                        }
                    )
                )

    elif msg_type == "task:adjust_duration":
        task_id = msg.get("taskId")
        delta_sec = msg.get("deltaSeconds")
        set_rem = msg.get("setRemainingSeconds")
        if isinstance(task_id, str):
            ok, notice, capped = simulation.adjust_task_duration(
                task_id,
                float(delta_sec) if isinstance(delta_sec, (int, float)) else None,
                float(set_rem) if isinstance(set_rem, (int, float)) else None,
            )
            if ok:
                if notice or capped:
                    t_obj = simulation._find_task(task_id)
                    await websocket.send_text(
                        json.dumps(
                            {
                                "type": "task:accepted",
                                "taskId": task_id,
                                "tx": t_obj.tx if t_obj else 0,
                                "ty": t_obj.ty if t_obj else 0,
                                "duration": round(t_obj.duration, 2) if t_obj else 0,
                                "remainingDuration": round(t_obj.remaining_duration(), 2) if t_obj else 0,
                                "notice": notice,
                                "capped": capped,
                            }
                        )
                    )
                if simulation.world_dirty:
                    simulation.world_dirty = False
                    await broadcast_text(json.dumps(simulation.get_world_delta_payload()))
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))
            elif notice:
                t_obj = simulation._find_task(task_id)
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "task:rejected",
                            "tx": t_obj.tx if t_obj else 0,
                            "ty": t_obj.ty if t_obj else 0,
                            "reason": notice,
                        }
                    )
                )

    elif msg_type == "animal:call":
        animal_id = msg.get("animalId")
        if isinstance(animal_id, str):
            if simulation.call_animal(animal_id):
                stats.gameplay("animal_called", {"animalId": animal_id})
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))

    elif msg_type == "task:reorder":
        task_id = msg.get("taskId")
        direction = msg.get("direction")
        if isinstance(task_id, str) and direction in ("up", "down"):
            if simulation.reorder_pending_task(task_id, direction):
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))

    elif msg_type == "task:cancel":
        task_id = msg.get("taskId")
        if isinstance(task_id, str):
            if simulation.cancel_task(task_id):
                if simulation.world_dirty:
                    simulation.world_dirty = False
                    await broadcast_text(json.dumps(simulation.get_world_delta_payload()))
                await broadcast_text(json.dumps(simulation.get_state_update_payload()))

    elif msg_type == "task:clear":
        clear_all = bool(msg.get("clearAll", False))
        if clear_all:
            simulation.clear_all_tasks()
        else:
            simulation.clear_pending_tasks()
        if simulation.world_dirty:
            simulation.world_dirty = False
            await broadcast_text(json.dumps(simulation.get_world_delta_payload()))
        await broadcast_text(json.dumps(simulation.get_state_update_payload()))

    elif msg_type == "history:clear":
        simulation.clear_history()
        stats.gameplay("history_cleared")
        if simulation.world_dirty:
            simulation.world_dirty = False
            await broadcast_text(json.dumps(simulation.get_world_delta_payload()))

    elif isinstance(msg_type, str) and (
        msg_type.startswith("inventory:") or msg_type.startswith("storage:")
    ):
        result = simulation.handle_inventory_command(msg)
        record_inventory_result(msg, result)
        if isinstance(msg.get("clientRef"), (str, int)):
            result["clientRef"] = msg["clientRef"]
        await websocket.send_text(json.dumps(result))
        if simulation.world_dirty:
            simulation.world_dirty = False
            await broadcast_text(json.dumps(simulation.get_world_delta_payload()))
        await broadcast_text(json.dumps(simulation.get_state_update_payload()))

    elif msg_type == "ping":
        await websocket.send_text(json.dumps({"type": "pong"}))


def record_inventory_result(msg: dict, result: dict) -> None:
    """Low-volume statistics for storage use; item movements themselves come from the simulation."""
    request = result.get("request")
    if request == "storage:configure" and result.get("ok"):
        changed = sorted(k for k in ("name", "color", "filter") if k in msg)
        stats.gameplay("container_configured", {"containerId": result.get("containerId"), "changed": changed})
    elif request == "storage:approach":
        stats.gameplay("storage_approach", {"containerId": result.get("containerId"), "ok": bool(result.get("ok")),
                                            "travelling": bool(result.get("travelling"))})
    elif request in ("inventory:transfer", "inventory:bulk", "inventory:drop", "inventory:collect") and not result.get("ok"):
        stats.gameplay("transfer_refused", {"request": request, "notice": result.get("notice")})
