# Phase Ledger

Handoff record for agent work in this repository, as required by LuxForge [AI Agent Governance](https://github.com/LuxForge-ltd/pillars/blob/main/standards/ai-agent-governance.md#phase-ledger). Read this before starting work; update it as part of each approved commit.

- Repository: `LuxForge-ltd/LuxGame`
- Integration branch: `Dev`
- Current version: see `VERSION`

## Approved Plans

- 2026-12-09 13:50 UTC, Ben (Claude project "Game - VibeDoku/LuxGame", thread "Deploy LuxGame to LuxRail"): `LuxForge-ltd/LuxGame`, the Google AI Studio export, is the canonical source; there is no separate Claude implementation to integrate. Clone it to `L:\LuxForge\LuxGame`, run and verify it locally, document it, set up governance, then give it a repeatable LuxRail deployment. No new gameplay features; any code changes to be proposed first. No Studio snapshot or integration-branch merge is needed: the existing history is the baseline. Physical Inventory & Storage comes after this.
- 2026-12-09 14:07 UTC, Ben (same thread): approved `phase-01-luxrail-deployment-setup`: governance files, creating `Dev`, the startup fixes (npm dependency conflict, Windows Python path, `PORT`), containerisation, documentation and regression tests. Routing: reuse existing infrastructure, no new Cloudflare tunnel, no new domain; report the LuxRail findings before any external routing change.
- 2026-12-09 15:38 UTC, Ben (same Claude project, phase 03 thread): approved phase 03, LFD-685, branch `phase-03-physical-inventory-storage`, version 0.0.3 from the 0.0.2 baseline: "Approved on both questions. Proceed with phase 03, LFD-685, branch `phase-03-physical-inventory-storage` and version 0.0.3." Building, placing and the berry press use LuxBot's physical inventory, with excess output dropped at its feet; `materials` is a derived read-only total; inputs are checked before anything is consumed; partial stacks stay usable when all slots are full; drops go on valid walkable tiles; all-but-one and locks apply consistently but not to rearranging; split stays safe across closing, disconnects and changed stacks; the queue keeps its look and behaviour and storage never changes it. No new recipes or crafting expansion. Approval needed before committing.
- 2026-12-09 16:31 UTC, Ben (same Claude project, thread for LFD-686, "LuxGame — Architecture and Statistics Plan Review"): approved the four-service architecture (game, API, PostgreSQL, Redis) on LuxRail with the existing public hostname and same-origin HTTP and WebSocket proxy; API, PostgreSQL and Redis private; the API stays a singleton; independent build triggers so a frontend-only change never restarts the API; no NPM, DNS or Cloudflare change. Approved phases 04 to 06 as a sequence, each with its own implementation, commit and merge approval, and phase 04 (`phase-04-split-game-api`, 0.0.4) to proceed. The PostgreSQL schema is not yet approved: a revised proposal (accounts and identities, worlds, timelines, snapshots, sessions, connections, process runs, robot position history, durable versus rebuildable data) must be approved before phase 05 starts. Not in these phases: new gameplay, multiplayer, full authentication, world restoration, timeline or statistics interfaces.
- 2026-12-09 16:55 UTC, Ben (same thread, "Phase 05 — Statistics Data Model Decisions"): each API restart that resets the world starts a new root `reset` timeline in the default world, distinct from snapshot branches; once persistence exists a restart resumes the timeline. Gameplay never pauses for statistics: bounded memory buffer, durable disk spool, idempotent replay, and when capacity is exhausted keep running, record the gap (period and dropped counts) from reserved capacity, report it in health and recover automatically. A dedicated 1 GB LuxRail volume for the API spool with configurable capacity. The lightweight client heartbeat (anonymous browser id, tab id, visibility, 30-second heartbeat, recent interaction) with connected, visible, active, visible-inactive and background time, no double-counting across tabs. Retention: connections 180 days, operational samples 90 days, everything needed for lifetime statistics indefinitely, with summaries before deletion. Schema approval is conditional on review of the complete SQL before migrations are implemented.

## Phases

| Phase | Branch | Status | Version | Pull request | Commit approval |
| --- | --- | --- | --- | --- | --- |
| 01 | `phase-01-luxrail-deployment-setup` | Done. Squash-merged into `Dev` as b1d340b. LuxRail `luxgame`/`dev` deploys from GitHub `Dev`; repository-based deploy verified on the LAN | 0.0.1 | #1 | Ben, 2026-12-09 14:42 UTC, same thread: "Approved. Commit using the proposed message, push and open the pull request into Dev." Merge: Ben, 2026-12-09 15:10 UTC, same thread: "Yes, squash-merge PR #1 into Dev." |
| 03 | `phase-03-physical-inventory-storage` | Squash-merged into `Dev` via #3; LuxRail Dev deploy to be verified | 0.0.3 | #3 | Ben, 2026-12-09 16:05 UTC, same phase 03 thread: "approvedf" in reply to the commit, push and pull request question. Merge: Ben, 2026-12-09 16:09 UTC, same thread: "yes" to squash-merging PR #3 into Dev |
| 04 | `phase-04-split-game-api` | Squash-merged into `Dev` via #4. LuxRail `api` service created (private, singleton), `API_URL` set on `luxgame`; cutover verification recorded below | 0.0.4 | #4 | Ben, 2026-12-09 17:10 UTC, same thread: "Phase 04 is approved for commit, push and creation of the pull request into Dev. You may also create the private LuxRail `api` service and verify its health and connectivity in preparation for the approved cutover." Merge: Ben, 2026-12-09 17:31 UTC, same thread: "Phase 04: Yes, approved. 1. Set API_URL on luxgame. 2. Squash-merge PR #4 into Dev. 3. Move the api service source to Dev." The one-time development world reset was accepted |
| 02 | `phase-02-record-phase-closeout` | Done. Squash-merged into `Dev`: records the phase 01 close-out, the repository-based deploy and the handover for Physical Inventory & Storage. Documentation only | 0.0.2 | #2 | Ben, 2026-12-09 15:10 UTC, same thread: "Complete LFD-682 and close the phase record once verification passes." Merge: Ben, 2026-12-09 15:17 UTC, same thread: "yes" to squash-merging PR #2 into Dev |

## Handoff Notes

- Jira: LFD-682.
- `Dev` was created from `main` (0e9a0b9) on 2026-12-09 and pushed.
- LuxRail: console `https://luxrail.luxforge.dev`; the CLI on JOYEUSE is `L:\LuxForge\bin\luxrail.exe`, already signed in. Apps are named `<app>.luxforge.dev`; the LAN wildcard goes to Nginx Proxy Manager, which forwards unknown names to LuxRail, and the public wildcard is behind Cloudflare Access. See `docs/deployment.md`.
- `luxrail.dev` does not exist in DNS. Ben confirmed `luxgame.luxforge.dev` on 2026-12-09 14:18 UTC (same thread) and asked for the existing routing, certificate and Access to be used, with any infrastructure change investigated and presented first.
- LuxRail project `luxgame` (environment `dev`, renamed from the default `production`) and service `luxgame` were created on 2026-12-09. Since the phase 01 merge the service builds from GitHub `LuxForge-ltd/LuxGame` branch `Dev`; deployment `dep_01m9dnph7pq49hk4xq8arazbah` (commit b1d340b) passed the health check, the `wss://` smoke check and desktop and mobile Chromium checks on the LAN on 2026-12-09.
- External access through Cloudflare Access is being tested by Ben from his phone. NPM, DNS and Cloudflare were left unchanged on his instruction; the LAN plain-HTTP redirect stays a known issue.

### Phase 04: game and API services (LFD-686)

- `Dockerfile.game` + `luxrail.json` (service `luxgame`) and `Dockerfile.api` + `luxrail.api.json` (new service `api`, config file path set on the service). `server.ts` proxies to `API_URL` and starts the simulation itself only when `API_URL` is unset (`npm run dev`). The game has its own `/healthz`. Watch paths keep the builds independent, pinned by `tests/test_deploy_config.py`. `compose.yaml` runs the same layout locally.
- The LuxRail cutover order is in `docs/deployment.md`: create `api`, set `API_URL` on `luxgame`, then merge.
- Phases 05 (PostgreSQL statistics, 0.0.5) and 06 (Redis cache, 0.0.6) follow, each needing its own approvals; 05 needs the revised schema approved first.

### Phase 03: Physical Inventory & Storage (LFD-685)

- Items now live in LuxBot's 27-slot inventory, three starter storage boxes and ground piles (`backend/inventory.py`, `backend/storage.py`); `materials` is derived. See "Physical inventory and storage" in `docs/architecture.md`.
- Checked on JOYEUSE: 52 pytest tests, `npm run lint`, `npm run build`, `docker build` and `scripts/smoke_check.py` against the container, and in-browser play on desktop (1024 x 768) and mobile (375 x 812, touch events) of transfers, drag, split, lock, all-but-one, bulk buttons, drop and pick-up, rename, colour, filter, walk-to-box, gathering and the queue.
- Not started: the next gameplay phase.

### Earlier handover: Physical Inventory & Storage (now done in phase 03)

- Ben holds a detailed specification; it is not in this repository yet. Ask for it before planning.
- Today the robot's stock is a single global count, `WorldSimulation.materials` in `backend/simulation.py` (logs, stone, berries, fibers, planks, cut_stone, berry_press). Gathering adds to it (`_award_continuous_gather_yield`), crafting and building take from it (`_consume_materials`), and the HUD bar in `src/App.tsx` shows it. Nothing is physical: there are no stacks, carried loads or containers.
- Related pieces that already exist: hosted items on `item_host` surfaces such as tables and shelves (`HOSTED_ITEM_CATALOG`, at most 2 per surface), `relocate` tasks that carry one world object (`carrying_object`), and the data catalogues in `backend/world_map.py`. Reuse them rather than add parallel systems.
- Keep the instruction rules pinned by `tests/test_robot_tasks.py` (5 s clicks to 60 s, 24 h queue, sequential work, manual movement only when idle) and extend those tests. A changed material model will touch `world:init`, `world:delta` and the HUD; `tests/test_websocket_api.py` and `scripts/smoke_check.py` read `materials` and need updating with it.
- Still deferred: persistence (the world resets on deploy), offline progression, automated logistics and the other items in `AGENTS.md`. State is one shared world, so all testers share the robot and its stock.
- Each phase: branch from `Dev`, run the README checks on JOYEUSE, merge, then the `Dev` deploy to `luxgame.luxforge.dev` follows automatically; repeat `scripts/smoke_check.py` against it.
- Checks: `npm ci`, `npm run lint`, `npm run build`, `pytest`, the Docker build, and `scripts/smoke_check.py` against the running container, as listed in the README.
