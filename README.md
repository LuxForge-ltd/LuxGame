# LuxGame

A relaxed, mobile-first 2D pixel-art sandbox by LuxForge. You give a small robot, LuxBot, timed
instructions: gather wood, stone, berries and fibres, then craft and build in a shared meadow
where animals wander. The prototype began in Google AI Studio and is now developed here.

- Repository: `LuxForge-ltd/LuxGame` (integration branch `Dev`)
- Deployment: LuxRail project `luxgame` at `https://luxgame.luxforge.dev` (see [docs/deployment.md](docs/deployment.md))
- Work tracking: Jira `LFD-682`
- How it fits together: [docs/architecture.md](docs/architecture.md)
- Known issues and open questions: [docs/known-issues.md](docs/known-issues.md)

## Requirements

- Node.js 22 or later (JOYEUSE runs Node 26) and npm
- Python 3.11 or later

## Run it locally

```powershell
npm ci
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
npm run dev
```

On Linux or macOS use `.venv/bin/python` instead. Open <http://localhost:3000>.

`npm run dev` starts one Node server on port 3000. It serves the frontend through Vite, starts
the Python simulation (FastAPI on `127.0.0.1:8765`) with the `.venv` interpreter, and forwards
`/api/*` and the `/ws` WebSocket to it. If `.venv` has no FastAPI, the server tries to create it
and install `requirements.txt` itself.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server on port 3000 (Vite middleware, no hot reload of the simulation) |
| `npm run build` | Production frontend build into `dist/` |
| `npm start` | Production server: serves `dist/` and the simulation on port 3000 |
| `npm run lint` | TypeScript type check |
| `.venv\Scripts\python -m pytest` | Simulation and WebSocket regression tests |
| `.venv\Scripts\python scripts\smoke_check.py <url>` | Smoke check of a running game (health, page, WebSocket, a real gather) |

Environment variables: `PORT` (default 3000), `PYTHON_PORT` (default 8765), and `PYTHON` to
pick the interpreter used to create `.venv`. Nothing else is needed. The Gemini and `APP_URL`
settings in `.env.example` are left over from AI Studio and unused.

## Container

```powershell
docker build -t luxgame .
docker run --rm -p 3000:3000 luxgame
```

The image builds the frontend, installs the Python simulation into `/app/.venv`, runs as a
non-root user, reports health from `/api/health`, and stops cleanly on `SIGTERM`.

## Checks before a pull request

Run on JOYEUSE or another build device listed in Pillars `standards/devices.md`:

1. `npm ci` and `npm run lint`
2. `npm run build`
3. `.venv\Scripts\python -m pytest`
4. `docker build -t luxgame .`, run it, and `scripts\smoke_check.py http://localhost:<port>`
5. A browser check: robot movement, quick-click gathering, the queue, the history panel, and
   moving items between LuxBot and a storage box (click, right-click, drag, drop on the ground)

## Game state

There is one shared world in memory. Everyone who opens the game controls the same robot, and
the world resets when the server restarts or is redeployed. Persistence is out of scope for now.
