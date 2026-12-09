# Phase Ledger

Handoff record for agent work in this repository, as required by LuxForge [AI Agent Governance](https://github.com/LuxForge-ltd/pillars/blob/main/standards/ai-agent-governance.md#phase-ledger). Read this before starting work; update it as part of each approved commit.

- Repository: `LuxForge-ltd/LuxGame`
- Integration branch: `Dev`
- Current version: see `VERSION`

## Approved Plans

- 2026-12-09 13:50 UTC, Ben (Claude project "Game - VibeDoku/LuxGame", thread "Deploy LuxGame to LuxRail"): `LuxForge-ltd/LuxGame`, the Google AI Studio export, is the canonical source; there is no separate Claude implementation to integrate. Clone it to `L:\LuxForge\LuxGame`, run and verify it locally, document it, set up governance, then give it a repeatable LuxRail deployment. No new gameplay features; any code changes to be proposed first. No Studio snapshot or integration-branch merge is needed: the existing history is the baseline. Physical Inventory & Storage comes after this.
- 2026-12-09 14:07 UTC, Ben (same thread): approved `phase-01-luxrail-deployment-setup`: governance files, creating `Dev`, the startup fixes (npm dependency conflict, Windows Python path, `PORT`), containerisation, documentation and regression tests. Routing: reuse existing infrastructure, no new Cloudflare tunnel, no new domain; report the LuxRail findings before any external routing change.
- 2026-12-09 15:38 UTC, Ben (same Claude project, phase 03 thread): approved phase 03, LFD-685, branch `phase-03-physical-inventory-storage`, version 0.0.3 from the 0.0.2 baseline: "Approved on both questions. Proceed with phase 03, LFD-685, branch `phase-03-physical-inventory-storage` and version 0.0.3." Building, placing and the berry press use LuxBot's physical inventory, with excess output dropped at its feet; `materials` is a derived read-only total; inputs are checked before anything is consumed; partial stacks stay usable when all slots are full; drops go on valid walkable tiles; all-but-one and locks apply consistently but not to rearranging; split stays safe across closing, disconnects and changed stacks; the queue keeps its look and behaviour and storage never changes it. No new recipes or crafting expansion. Approval needed before committing.

## Phases

| Phase | Branch | Status | Version | Pull request | Commit approval |
| --- | --- | --- | --- | --- | --- |
| 01 | `phase-01-luxrail-deployment-setup` | Done. Squash-merged into `Dev` as b1d340b. LuxRail `luxgame`/`dev` deploys from GitHub `Dev`; repository-based deploy verified on the LAN | 0.0.1 | #1 | Ben, 2026-12-09 14:42 UTC, same thread: "Approved. Commit using the proposed message, push and open the pull request into Dev." Merge: Ben, 2026-12-09 15:10 UTC, same thread: "Yes, squash-merge PR #1 into Dev." |
| 03 | `phase-03-physical-inventory-storage` | Squash-merged into `Dev` via #3; LuxRail Dev deploy to be verified | 0.0.3 | #3 | Ben, 2026-12-09 16:05 UTC, same phase 03 thread: "approvedf" in reply to the commit, push and pull request question. Merge: Ben, 2026-12-09 16:09 UTC, same thread: "yes" to squash-merging PR #3 into Dev |
| 02 | `phase-02-record-phase-closeout` | Done. Squash-merged into `Dev`: records the phase 01 close-out, the repository-based deploy and the handover for Physical Inventory & Storage. Documentation only | 0.0.2 | #2 | Ben, 2026-12-09 15:10 UTC, same thread: "Complete LFD-682 and close the phase record once verification passes." Merge: Ben, 2026-12-09 15:17 UTC, same thread: "yes" to squash-merging PR #2 into Dev |

## Handoff Notes

- Jira: LFD-682.
- `Dev` was created from `main` (0e9a0b9) on 2026-12-09 and pushed.
- LuxRail: console `https://luxrail.luxforge.dev`; the CLI on JOYEUSE is `L:\LuxForge\bin\luxrail.exe`, already signed in. Apps are named `<app>.luxforge.dev`; the LAN wildcard goes to Nginx Proxy Manager, which forwards unknown names to LuxRail, and the public wildcard is behind Cloudflare Access. See `docs/deployment.md`.
- `luxrail.dev` does not exist in DNS. Ben confirmed `luxgame.luxforge.dev` on 2026-12-09 14:18 UTC (same thread) and asked for the existing routing, certificate and Access to be used, with any infrastructure change investigated and presented first.
- LuxRail project `luxgame` (environment `dev`, renamed from the default `production`) and service `luxgame` were created on 2026-12-09. Since the phase 01 merge the service builds from GitHub `LuxForge-ltd/LuxGame` branch `Dev`; deployment `dep_01m9dnph7pq49hk4xq8arazbah` (commit b1d340b) passed the health check, the `wss://` smoke check and desktop and mobile Chromium checks on the LAN on 2026-12-09.
- External access through Cloudflare Access is being tested by Ben from his phone. NPM, DNS and Cloudflare were left unchanged on his instruction; the LAN plain-HTTP redirect stays a known issue.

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
