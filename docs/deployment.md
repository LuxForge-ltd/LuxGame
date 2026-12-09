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
| Service | `luxgame`: GitHub source `LuxForge-ltd/LuxGame`, branch `Dev`, built from the root `Dockerfile` with the settings in `luxrail.json`; new commits on `Dev` deploy automatically |
| Settings as code | `luxrail.json`: Dockerfile build, health check `/api/health`, one replica, singleton, no overlap, 5 s draining |
| Port | 8080: LuxRail sets `PORT=8080` and `server.ts` listens on it (3000 is only the local default); the domain targets 8080 |
| Variables and secrets | None needed |
| Volumes and databases | None: state is in memory and resets on every deploy (persistence is out of scope) |
| Hostname | `luxgame.luxforge.dev`, a custom domain on the service |

One replica and `singleton` matter: the world lives in the process, so two copies would be two
different worlds, and an overlapping deploy would split players between them.

## How requests reach it

The `<app>.luxforge.dev` convention needs no per-app DNS or proxy work:

- **LAN:** the PowerDNS wildcard sends `*.luxforge.dev` to Nginx Proxy Manager (10.10.128.1),
  which holds the `*.luxforge.dev` Let's Encrypt certificate and forwards names it has no host
  for to LuxRail. LuxRail routes the name to the service that claims it as a domain.
- **Internet:** public `*.luxforge.dev` goes through Cloudflare behind the wildcard Access
  application (admin-only login).

The page, `/api/*` and the `/ws` WebSocket all use the same origin, so there is no mixed
content, and the Python simulation listens only on `127.0.0.1` inside the container.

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

## Day to day

- New commits on `Dev` deploy automatically. **Deploy latest commit** or `luxrail redeploy`
  redeploys by hand; rollbacks are on the Deployments tab.
- `luxrail logs -s luxgame` shows application logs; `luxrail logs --build` the image build;
  `luxrail status` the service and its URL.
- A deploy is done when the service is **Active**, its health check passes, and
  `scripts\smoke_check.py https://luxgame.luxforge.dev` passes from the LAN.

## Verification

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
