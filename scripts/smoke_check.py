"""Smoke check of a running LuxGame: health, WebSocket, a quick gather, and the activity history.

Usage:
    python scripts/smoke_check.py http://localhost:3000
    python scripts/smoke_check.py https://luxgame.luxforge.dev   (from the LAN)

It queues a 5-second gather on the tree nearest the robot, waits for it to finish, and checks
that logs went up and the history gained an entry. The game has one shared world, so this
really changes the running game's state (state resets on restart; there is no persistence).
Exit code 0 means every check passed.
"""

from __future__ import annotations

import asyncio
import json
import ssl
import sys
import urllib.request

import websockets


def fail(message: str) -> None:
    print(f"FAIL {message}")
    sys.exit(1)


async def recv_type(ws, wanted: set[str], timeout: float = 10.0) -> dict:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while True:
        left = end - loop.time()
        if left <= 0:
            raise TimeoutError(f"no {wanted} message within {timeout}s")
        msg = json.loads(await asyncio.wait_for(ws.recv(), left))
        if msg.get("type") in wanted:
            return msg


async def world_init(url: str) -> dict:
    async with websockets.connect(url, open_timeout=10) as ws:
        return await recv_type(ws, {"world:init"})


async def main(base: str) -> None:
    base = base.rstrip("/")
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(f"{base}/api/health", timeout=10, context=ctx if base.startswith("https") else None) as r:
        health = json.load(r)
    if health.get("status") != "ok":
        fail(f"health: {health}")
    print(f"ok   health: tick {health.get('tick')}, clients {health.get('clients')}")

    with urllib.request.urlopen(f"{base}/", timeout=10, context=ctx if base.startswith("https") else None) as r:
        page = r.read().decode("utf-8", "replace")
    if "<div id=\"root\">" not in page:
        fail("index page has no #root element")
    print("ok   index page served")

    ws_url = ("wss://" if base.startswith("https") else "ws://") + base.split("://", 1)[1] + "/ws"
    async with websockets.connect(ws_url, open_timeout=10) as ws:
        init = await recv_type(ws, {"world:init"})
        print(f"ok   websocket {ws_url}: world:init with {len(init['map']['objects'])} objects")
        logs_before = init["materials"]["logs"]
        history_before = len(init["activityHistory"])
        if init["taskQueue"]:
            fail("the robot already has work queued; run this on an idle game")

        player = init["player"]
        tile = init["map"].get("tileSize", 16)
        px, py = int(player["x"] // tile), int(player["y"] // tile)
        tree = min(
            (o for o in init["map"]["objects"] if o["kind"] == "tree"),
            key=lambda o: abs(o["tx"] - px) + abs(o["ty"] - py),
        )
        await ws.send(json.dumps({"type": "gather:quick", "tx": tree["tx"], "ty": tree["ty"], "objectId": tree["id"]}))
        reply = await recv_type(ws, {"task:accepted", "task:rejected", "state:update"})
        if reply["type"] == "task:rejected":
            fail(f"gather rejected: {reply.get('reason')}")
        print(f"ok   quick gather queued on {tree['id']} at ({tree['tx']}, {tree['ty']})")

    for _ in range(30):
        await asyncio.sleep(2)
        after = await world_init(ws_url)
        if not after["taskQueue"] and len(after["activityHistory"]) > history_before:
            break
    else:
        fail("the gather did not finish within 60 seconds")

    gained = after["materials"]["logs"] - logs_before
    if gained <= 0:
        fail("logs did not increase")
    print(f"ok   task finished: logs +{gained}; history: {after['activityHistory'][-1]['summary']}")
    print("PASS")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"))
