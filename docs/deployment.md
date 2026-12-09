# Deployment on LuxRail

LuxGame deploys for development and testing to LuxRail, following Pillars
`standards/luxrail.md`. The LuxRail host runs deployments only: builds, tests and checks run on
a build device (JOYEUSE first), and LuxRail's own image build is part of the deployment.

## Where it runs

| Item | Value |
| --- | --- |
| LuxRail console and API | `https://luxrail.luxforge.dev` (the CLI may also show the legacy alias `luxrail.home.luxforge.dev`; same install) |
| CLI on JOYEUSE | `L:\LuxForge\bin\luxrail.exe`, signed in as the operator (`luxrail whoami`) |
| Project / environment | `luxgame` / `dev` |
| Services | `luxgame` (the game) and `api` (the simulation), both from GitHub `LuxForge-ltd/LuxGame` branch `Dev`; new commits deploy automatically, each service only when its watch paths change |
| Settings as code | `luxgame`: `luxrail.json` (`Dockerfile.game`, health `/healthz`, one replica). `api`: `luxrail.api.json`, selected with the service's config file path (`Dockerfile.api`, health `/api/health`, one replica, singleton, no overlap, 5 s draining) |
| Port | 8080 for both: LuxRail sets `PORT=8080` and each listens on it; the domain targets the game's 8080 |
| Variables | `luxgame`: `API_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:8080` (resolves to `http://api.internal:8080`). `api`: none yet; from 0.0.5 the statistics variables below |
| Volumes and databases | None yet: state is in the API's memory and resets when the API redeploys. From 0.0.5: PostgreSQL 17 for statistics and a volume on `api` for the statistics spool (below) |
| Hostname | `luxgame.luxforge.dev`, a custom domain on `luxgame` only; `api` has no public domain |

One replica and `singleton` matter for `api`: the world lives in its process, so two copies would be
two different worlds, and an overlapping deploy would split players between them. The game service
holds no state.

## How requests reach it

The `<app>.luxforge.dev` convention needs no per-app DNS or proxy work:

- **LAN:** the PowerDNS wildcard sends `*.luxforge.dev` to Nginx Proxy Manager (10.10.128.1),
  which holds the `*.luxforge.dev` Let's Encrypt certificate and forwards names it has no host
  for to LuxRail. LuxRail routes the name to the service that claims it as a domain.
- **Internet:** public `*.luxforge.dev` goes through Cloudflare behind the wildcard Access
  application (admin-only login).

The page, `/api/*` and the `/ws` WebSocket all use the same origin, so there is no mixed
content and no NPM, DNS or Cloudflare change for the API. LuxRail routes domains by host name, not
by path, so the game service does the path split: it passes `/api/*` and `/ws` to `api.internal`
over LuxRail's private network, which only services in the same project and environment can reach.

## First deployment

From a LuxGame checkout on JOYEUSE, after the checks in the README pass:

```powershell
$env:LUXRAIL_NO_UPDATE = '1'   # optional: skip the CLI self-update check
luxrail init --name luxgame                                   # creates the project and links this folder
luxrail add --repo LuxForge-ltd/LuxGame                       # name the service luxgame
luxrail service source connect --repo LuxForge-ltd/LuxGame --branch Dev -s luxgame
luxrail logs --build -s luxgame                               # watch the image build
luxrail domain luxgame.luxforge.dev -s luxgame --port 8080 --wait
```

`luxrail domain` then reminds you to add the name to a Cloudflare tunnel. Nothing was added for
LuxGame: see the verification notes below for what is and is not yet confirmed on the internet path.

`luxrail up -s luxgame` deploys the working tree instead of a commit; use it only to try a
change before it is committed.

## Two services (from 0.0.4)

Before 0.0.4 `luxgame` was one container that also ran the simulation. The split, once, from a
LuxGame checkout on JOYEUSE (the merge into `Dev` comes last, so the old image keeps serving until
the API is ready):

```powershell
luxrail link -p luxgame -e dev
luxrail add --repo LuxForge-ltd/LuxGame                       # name the service api
luxrail service source connect --repo LuxForge-ltd/LuxGame --branch Dev -s api
luxrail environment edit --service-config api build.configPath luxrail.api.json
luxrail logs --build -s api                                   # wait until api is healthy
luxrail variables set 'API_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:8080' -s luxgame
```

Then merge the 0.0.4 pull request: `luxgame` rebuilds from `Dockerfile.game` and proxies to `api`.
Rollback: redeploy the previous `luxgame` deployment (the all-in-one image, which ignores `API_URL`).

## Statistics (from 0.0.5)

The 0.0.5 API image installs Foundry from the private LuxForge feed and records statistics into
PostgreSQL (see [statistics.md](statistics.md)). Until the steps below are done the API runs
exactly as before and its health shows `statistics: disabled`, except for step 1: **the api image
cannot build without the feed token**, so set it before merging 0.0.5 into `Dev`. Each step needs
the operator's go; the migration (step 5) needs its own explicit approval.

1. Feed token (the operator; never committed, never printed). A sealed variable reaches the build
   as the BuildKit secret of the same name:
   `luxrail variables set LUXFORGE_FEED_TOKEN=<token> -s api`, then seal it in the console
   (**Variables**, the variable's menu, **Seal**).
2. PostgreSQL 17, private to the project: `luxrail add -d postgres` (service `Postgres`).
3. The spool volume on `api` (one volume per service; the image's spool is `/data/stats-spool`
   and stays under 900 MB plus a small gap file): `luxrail volume add --mount /data -s api`.
   If the API cannot write there (health shows `spool: unavailable`), set **Run as user** to `0`:
   the start script then gives the spool to the `luxgame` account and drops to it.
4. Variables on `api`:

   ```powershell
   luxrail variables set 'LUXGAME_DB_HOST=${{Postgres.PGHOST}}' 'LUXGAME_DB_PORT=${{Postgres.PGPORT}}' `
     'LUXGAME_DB_NAME=${{Postgres.PGDATABASE}}' 'LUXGAME_DB_USER=${{Postgres.PGUSER}}' `
     'LUXGAME_DB_PASSWORD=${{Postgres.PGPASSWORD}}' -s api
   ```

   The API now starts recording into its spool and reports `database: migration_pending`.
5. Apply the migration, once, with Foundry's runner inside the running API:

   ```powershell
   'python -m backend.stats.schema status' | luxrail ssh -s api
   'python -m backend.stats.schema migrate' | luxrail ssh -s api
   ```

   Health then shows `database: connected` and the spool drains into PostgreSQL.

Deploys never apply migrations. `luxrail connect Postgres` opens `psql` for checks, for example
`SELECT status, count(*) FROM luxgame.timeline_integrity GROUP BY 1`.

## Day to day

- New commits on `Dev` deploy automatically. **Deploy latest commit** or `luxrail redeploy`
  redeploys by hand; rollbacks are on the Deployments tab.
- `luxrail logs -s luxgame` shows the game's logs and `luxrail logs -s api` the simulation's; `luxrail logs --build` the image build;
  `luxrail status` the service and its URL.
- A deploy is done when the service is **Active**, its health check passes, and
  `scripts\smoke_check.py https://luxgame.luxforge.dev` passes from the LAN.

## Verification

Game and API split, 2026-12-09 (0.0.4, commit 8f49068, checks run from JOYEUSE): both services
online from `Dev`; HTTPS, `/healthz`, `/api/health`, `scripts/smoke_check.py` over `wss://`, and
desktop and iPhone 13 browser checks passed; the `luxgame` replica reached `api.internal:8080`
over HTTP and WebSocket; redeploying `luxgame` alone kept the API world (tick continued from
3205 to 5824). `api` has no public domain.

First deployment, 2026-12-09 (checks run from JOYEUSE):

- LuxRail project `luxgame`, environment `dev`, service `luxgame`: first deployed from the phase 01
  working tree with `luxrail up`, then switched to GitHub `Dev`. Deployment
  `dep_01m9dnph7pq49hk4xq8arazbah` built commit `b1d340b` using `luxrail.json`; the replica is
  healthy and the service shows "Deployed via a commit". The LAN checks below were repeated on it.
- LAN: `https://luxgame.luxforge.dev` resolves to Nginx Proxy Manager, the certificate is valid,
  `scripts/smoke_check.py` passed over `wss://` (a real 5-second gather and its history entry),
  and Chromium (Playwright 1.49.1) loaded the game at 1280 x 800 and as an iPhone 13 with the
  WebSocket connected and no console errors.
- Internet: `https://luxgame.luxforge.dev`, `/api/health` and the `/ws` upgrade all get the
  Cloudflare Access login (302) from outside. Whether the game and its WebSocket work after
  signing in is not yet confirmed.
- Plain `http://luxgame.luxforge.dev` on the LAN is served without a redirect to HTTPS (the Nginx
  Proxy Manager catch-all does not force SSL).

Each deployment report names the LuxRail project, environment and deployment, the device that
ran the checks, and the results of: the build, the health check, HTTPS, the WebSocket, the
smoke check, and a desktop and mobile browser check (movement, gathering, the queue, history).
