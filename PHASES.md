# Phase Ledger

Handoff record for agent work in this repository, as required by LuxForge [AI Agent Governance](https://github.com/LuxForge-ltd/pillars/blob/main/standards/ai-agent-governance.md#phase-ledger). Read this before starting work; update it as part of each approved commit.

- Repository: `LuxForge-ltd/LuxGame`
- Integration branch: `Dev`
- Current version: see `VERSION`

## Approved Plans

- 2026-12-09 13:50 UTC, Ben (Claude project "Game - VibeDoku/LuxGame", thread "Deploy LuxGame to LuxRail"): `LuxForge-ltd/LuxGame`, the Google AI Studio export, is the canonical source; there is no separate Claude implementation to integrate. Clone it to `L:\LuxForge\LuxGame`, run and verify it locally, document it, set up governance, then give it a repeatable LuxRail deployment. No new gameplay features; any code changes to be proposed first. No Studio snapshot or integration-branch merge is needed: the existing history is the baseline. Physical Inventory & Storage comes after this.
- 2026-12-09 14:07 UTC, Ben (same thread): approved `phase-01-luxrail-deployment-setup`: governance files, creating `Dev`, the startup fixes (npm dependency conflict, Windows Python path, `PORT`), containerisation, documentation and regression tests. Routing: reuse existing infrastructure, no new Cloudflare tunnel, no new domain; report the LuxRail findings before any external routing change.

## Phases

| Phase | Branch | Status | Version | Pull request | Commit approval |
| --- | --- | --- | --- | --- | --- |
| 01 | `phase-01-luxrail-deployment-setup` | Committed; pull request into `Dev` open. Deployed to LuxRail `luxgame`/`dev` and verified on the LAN; repository-based deploy from `Dev` to follow the merge | 0.0.1 | see pull requests | Ben, 2026-12-09 14:42 UTC, same thread: "Approved. Commit using the proposed message, push and open the pull request into Dev." No merge authorisation recorded yet |

## Handoff Notes

- Jira: LFD-682.
- `Dev` was created from `main` (0e9a0b9) on 2026-12-09 and pushed.
- LuxRail: console `https://luxrail.luxforge.dev`; the CLI on JOYEUSE is `L:\LuxForge\bin\luxrail.exe`, already signed in. Apps are named `<app>.luxforge.dev`; the LAN wildcard goes to Nginx Proxy Manager, which forwards unknown names to LuxRail, and the public wildcard is behind Cloudflare Access. See `docs/deployment.md`.
- `luxrail.dev` does not exist in DNS. Ben confirmed `luxgame.luxforge.dev` on 2026-12-09 14:18 UTC (same thread) and asked for the existing routing, certificate and Access to be used, with any infrastructure change investigated and presented first.
- LuxRail project `luxgame` (environment `dev`, renamed from the default `production`) and service `luxgame` were created on 2026-12-09; the first deploy is an upload of this phase's working tree. After merge, connect the service to GitHub `LuxForge-ltd/LuxGame` branch `Dev` (`luxrail service source connect --repo LuxForge-ltd/LuxGame --branch Dev -p luxgame -e dev -s luxgame`).
- Checks: `npm ci`, `npm run lint`, `npm run build`, `pytest`, the Docker build, and `scripts/smoke_check.py` against the running container, as listed in the README.
