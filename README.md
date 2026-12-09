# LuxGame

A relaxed, mobile-first 2D pixel-art sandbox by LuxForge. You give a small robot, LuxBot, timed
instructions: gather wood, stone, berries and fibres, then craft and build in a shared meadow
where animals wander. The prototype began in Google AI Studio and is now developed here.

- Repository: `LuxForge-ltd/LuxGame` (integration branch `Dev`)
- Deployment: LuxRail project `luxgame` at `https://luxgame.luxforge.dev` (see [docs/deployment.md](docs/deployment.md))
- Work tracking: Jira `LFD-686` (earlier: `LFD-682`, `LFD-685`)
- How it fits together: [docs/architecture.md](docs/architecture.md)
- Game statistics (PostgreSQL): [docs/statistics.md](docs/statistics.md)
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

`requirements-dev.txt` includes Foundry (the `luxforge` package) for the game statistics, which
installs only from the private LuxForge feed: point pip at the feed first (`PIP_INDEX_URL` with
your feed token), and never install `luxforge` from PyPI. Without it, install
`requirements.txt` and `pytest httpx` instead: the game runs, and statistics report `disabled`.

`npm run dev` starts one Node server on port 3000. It serves the frontend through Vite, starts
the Python simulation (FastAPI on `127.0.0.1:8765`) with the `.venv` interpreter, and forwards
`/api/*` and the `/ws` WebSocket to it. If `.venv` has no FastAPI, the server tries to create it
and install `requirements.txt` itself. Deployed, the game and the API are two services (see
[docs/architecture.md](docs/architecture.md)); locally one command still runs both.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server on port 3000 (Vite middleware, no hot reload of the simulation) |
| `npm run build` | Production frontend build into `dist/` |
| `npm start` | Production server: serves `dist/` on port 3000; starts the simulation itself unless `API_URL` is set |
| `npm run lint` | TypeScript type check |
| `.venv\Scripts\python -m pytest` | Simulation, WebSocket and statistics tests (the PostgreSQL ones run when `LUXGAME_TEST_PG_HOST` is set; see [docs/statistics.md](docs/statistics.md)) |
| `.venv\Scripts\python scripts\smoke_check.py <url>` | Smoke check of a running game (health, page, WebSocket, a real gather) |

Environment variables: `PORT` (default 3000), `PYTHON_PORT` (default 8765), `PYTHON` to
pick the interpreter used to create `.venv`, and `API_URL` to use an API that is already running
(for example `http://localhost:8080`) instead of starting one. Nothing else is needed. The Gemini and `APP_URL`
settings in `.env.example` are left over from AI Studio and unused.

## Container

Two images, the same two services as on LuxRail:

| Image | Dockerfile | Serves | Health |
| --- | --- | --- | --- |
| Game | `Dockerfile.game` | The built frontend; passes `/api/*` and `/ws` to `API_URL` | `/healthz` (does not depend on the API) |
| API | `Dockerfile.api` | The Python simulation: `/api/*` and the `/ws` WebSocket; records statistics | `/api/health` |

The API image installs its dependencies from the LuxForge feed, so its build needs the feed token
as the BuildKit secret `LUXFORGE_FEED_TOKEN` (compose reads it from the environment variable of
that name). `compose.yaml` runs both images and PostgreSQL 17, private to the compose network:

```powershell
$env:LUXFORGE_FEED_TOKEN = '<feed token>'
docker compose up --build -d
.venv\Scripts\python scripts\smoke_check.py http://localhost:3000
docker compose down -v
```

Both images run as a non-root user and stop cleanly on `SIGTERM`. Restarting the game container
keeps the world; restarting the API resets it.

## Checks before a pull request

Run on JOYEUSE or another build device listed in Pillars `standards/devices.md`:

1. `npm ci` and `npm run lint`
2. `npm run build`
3. `.venv\Scripts\python -m pytest`, with a PostgreSQL 17 container for the statistics tests
   (see [docs/statistics.md](docs/statistics.md))
4. `docker compose up --build -d` (builds both images) and `scripts\smoke_check.py http://localhost:3000`
5. A browser check: robot movement, quick-click gathering, the queue, the history panel, and
   moving items between LuxBot and a storage box (click, right-click, drag, drop on the ground)

## Game state

There is one shared world in memory in the API. Everyone who opens the game controls the same
robot, and the world resets when the API restarts or is redeployed. Redeploying the game service
alone does not reset it. Persistence is out of scope for now. Each API start that resets the world
begins a new statistics timeline.
