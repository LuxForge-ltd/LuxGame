"""Checks the FastAPI health endpoint and the WebSocket protocol the Phaser client relies on."""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.main import app
from backend.world_map import PLAYER_SPAWN_TILE


def recv_until(ws, wanted: set[str], limit: int = 200) -> dict:
    for _ in range(limit):
        msg = ws.receive_json()
        if msg.get("type") in wanted:
            return msg
    raise AssertionError(f"no message of type {wanted}")


def test_health():
    with TestClient(app) as client:
        body = client.get("/api/health").json()
    assert body["status"] == "ok" and body["game"] == "LuxGame"


def test_world_init_ping_and_quick_gather():
    with TestClient(app) as client, client.websocket_connect("/ws") as ws:
        init = ws.receive_json()
        assert init["type"] == "world:init"
        for key in ("map", "player", "animals", "materials", "taskQueue", "queueCapacity", "activityHistory"):
            assert key in init

        ws.send_json({"type": "ping"})
        recv_until(ws, {"pong"})

        sx, sy = PLAYER_SPAWN_TILE
        tree = min(
            (o for o in init["map"]["objects"] if o["kind"] == "tree"),
            key=lambda o: abs(o["tx"] - sx) + abs(o["ty"] - sy),
        )
        ws.send_json({"type": "gather:quick", "tx": tree["tx"], "ty": tree["ty"], "objectId": tree["id"]})
        state = recv_until(ws, {"state:update", "task:rejected"})
        assert state["type"] == "state:update"
        queued = [t for t in state["taskQueue"] if t["payload"].get("objectId") == tree["id"]]
        assert queued and queued[0]["duration"] == 5.0

        ws.send_json({"type": "task:clear", "clearAll": True})
