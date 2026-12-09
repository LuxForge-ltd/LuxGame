# Game statistics

From 0.0.5 the API records what happens in the game into PostgreSQL: what players asked LuxBot to
do, every item it gathered, made, used or moved, what was built, where LuxBot went, and how long
players were connected and actually playing. It is recording only: nothing in the game reads it
back, and there is no statistics screen yet.

Statistics can never interrupt or change gameplay. The simulation only tells an observer what
happened (`WorldSimulation._emit`, which swallows any error); everything else runs on background
threads. Without database settings statistics are off and the game runs as before.

## How a record travels

```text
simulation (20 Hz loop) --> recorder --> memory buffer --spooler, 250 ms--> disk spool --writer--> PostgreSQL
                                          (20,000 records)                 (900 MB on /data)
```

| Stage | What it does | When it cannot |
| --- | --- | --- |
| `recorder.py`, `engagement.py` | Build small records with their own UUIDv7 ids and a per-timeline `seq`. | - |
| `writer.Pipeline.submit` | Adds to the memory buffer; never blocks or raises. | Buffer full: the record is dropped and counted in a recording gap. |
| spooler thread | Appends to the open segment `seg-<time>-<run>.open`, sealed (fsynced, renamed `.jsonl`) after 1 s or 1 MB. | Spool full or the volume failing: records wait in memory; the volume is retried every 5 s. |
| writer thread | Replays sealed segments in order, 500 records per transaction, and deletes a segment only after it committed. | Database down or schema not current: segments wait; retries back off to 60 s. |

Every statement is idempotent (`ON CONFLICT DO NOTHING`, or absolute totals that only move
forward), so a segment replayed after a crash changes nothing. A record PostgreSQL refuses is set
aside in `rejected.jsonl` beside the spool and counted in health; the rest of its batch is kept.

When records are lost, the loss is a **recording gap** (`recording_gaps`): its period, the exact
`seq` range lost, and counts by record type. Gaps are kept in `gaps.json` beside the spool, outside
its capacity, until PostgreSQL has them. Once records are kept again the gap closes by itself. A
process that stopped without a clean shutdown is closed on the next start (run `crash`, period
`crash`, sessions `recovered`) with a `process_crash` gap, because the last moments before it
stopped are unknown. `timeline_integrity` shows each timeline as `complete` or `incomplete`.

## What is recorded

| Table | Rows |
| --- | --- |
| `api_runs`, `simulation_periods` | Each API process, and each minute's checkpoint of the simulation it ran. |
| `timelines` | Every API start that resets the world begins a new root timeline: `genesis` the first time, `reset` after that. |
| `instructions`, `instruction_events` | An instruction when it is issued (who, what, where, requested time, queue at the time) and once when it ends: `completed`, `partial`, `cancelled`, `failed` or `abandoned` (server stop), why, the time worked and its History entry. |
| `item_events` | The starting inventory (`initial`), then every unit `gathered`, `manufactured`, `consumed` (for construction or crafting), `transferred` between LuxBot and a box, `dropped` to a pile or `collected` from one. Owned = initial + produced - consumed. |
| `world_change_events` | Things constructed, placed, relocated or removed. |
| `gameplay_events` | `inventory_full`, `animal_called`, `history_cleared`, `container_configured`, `storage_approach`, `transfer_refused`. |
| `robot_positions` | A `start` row, a `sample` every 30 s of simulation time if LuxBot moved more than a quarter tile, and a `waypoint` at each corner of its path (at most one per 2 s). Tile units. |
| `timeline_metrics_hourly` | Seconds moving, working, idle, gathering, crafting and constructing, distance in tiles, and simulated seconds, per bucket that never spans a UTC hour or a simulation hour. |
| `players`, `auth_identities`, `logins` | One anonymous player per browser (a random id in localStorage), and a login when a gameplay session starts. |
| `gameplay_sessions`, `connections`, `session_hours` | Sessions and engagement (below). |
| `world_samples` | Once a minute: players connected, queue, tick overrun and the statistics pipeline's own health. Optional: dropped first under pressure. |

## Sessions and engagement

Each browser tab says hello when its WebSocket opens (`client:hello`: browser id, tab id,
platform, browser family, version), then sends `client:heartbeat` every 30 s, when its visibility
changes, and on the first input after a quiet spell (`src/game/net/presence.ts`). Only visibility
and how long ago the last input was are sent; never what was typed or clicked, and never the user
agent.

A gameplay session is one player in one world. It opens on the first connection, continues through
reconnects within 10 minutes, and ends 10 minutes after the last tab closed (`idle_timeout`), or
when the API stops (`server_stop`). At every moment the player counts once, in the highest state of
any of their tabs: **active** (a tab visible with an input in the last 60 s), **visible but
inactive**, or **background** (connected, nothing visible). Time with no connection never counts.
`session_hours` keeps the seconds per session, timeline and UTC hour indefinitely; `connections`
rows are deleted after 180 days.

## Derived statistics and retention

Inserts mark the UTC days, simulation hours and players they touch as dirty, in the same
transaction, so late replays mark old buckets too. Every 5 minutes, once the spool has caught up,
the writer rebuilds the dirty buckets (`aggregate.py`): `timeline_daily`, `timeline_item_daily`,
`timeline_sim_hours`, `player_daily`, and for each touched timeline `timeline_item_totals`
(initial, produced, consumed, owned and peak) and `timeline_milestones` (first gathered, made,
constructed and placed of each kind). Once a day `apply_retention` summarises `world_samples` older
than 90 days into `operational_daily` before deleting them, and deletes closed connections older
than 180 days.

## Health

`GET /api/health` has a `statistics` section:

| Field | Meaning |
| --- | --- |
| `status` | `disabled` (no database settings), `ok`, `buffering` (records waiting in memory: the spool is slow or unavailable), `spooling` (records waiting on disk: the database is down, its schema is not current, or a backlog is replaying), `degraded` (records are being lost, or the spool is full or unavailable while the database is down). |
| `database` | `connected`, `unreachable`, `migration_pending` or `starting`; `migrationsPending` names them. |
| `pendingInMemory`, `spoolBytes`, `spoolCapacityBytes`, `spoolSegments`, `oldestPendingAgeSeconds` | The backlog. |
| `lastDatabaseWriteAt` | The last committed batch. |
| `droppedEvents`, `openGaps`, `droppedSamples`, `rejectedRecords`, `errors` | Losses and failures since the API started (open gaps include ones still to reach PostgreSQL). |

## Settings (API service)

| Variable | Default | Meaning |
| --- | --- | --- |
| `LUXGAME_DB_HOST`, `LUXGAME_DB_PORT`, `LUXGAME_DB_NAME`, `LUXGAME_DB_USER`, `LUXGAME_DB_PASSWORD` | unset | PostgreSQL (Foundry `postgres_settings` with the `LUXGAME_` prefix; `LUXGAME_DB_SSLMODE` and `LUXGAME_DB_SSLROOTCERT` too). Without a name and user, statistics are off. |
| `LUXGAME_STATS_SPOOL_DIR` | `/data/stats-spool` in the image | The spool, on the service's volume. |
| `LUXGAME_STATS_SPOOL_CAPACITY_BYTES` | 943718400 (900 MB) | Spool limit; leaves room on a 1 GB budget for the gap file and rejected records. |
| `LUXGAME_STATS_AUTO_MIGRATE` | off | `1` lets the API apply pending migrations itself. Used by `compose.yaml` only; never on LuxRail. |

## The schema

`backend/stats/migrations/0001_statistics.sql` (schema `luxgame`), applied with Foundry's
forward-only runner (`foundry.postgres.lifecycle.ForwardOnlyMigrations`: an advisory lock,
checksums, refusal of edited or unknown migrations) and recorded in `luxgame_migrations`:

```text
python -m backend.stats.schema status    # exit 0 when current, 1 when a migration is pending
python -m backend.stats.schema migrate   # apply pending migrations
```

Deploying never applies a migration: until it is applied, the API keeps every record in its spool
and reports `migration_pending`. Applied migrations are never edited; changes come as new files
added to `MIGRATION_ORDER` in `backend/stats/schema.py`.

## Tests

`tests/test_stats_recording.py` needs no database. `tests/test_stats_postgres.py` runs against a
real PostgreSQL 17 server and is skipped unless `LUXGAME_TEST_PG_HOST` is set; it creates and drops
its own databases, and includes the 96 targeted checks of the schema (`tests/sql/`), which need
`psql` or `LUXGAME_TEST_PG_CONTAINER` naming the server's container:

```powershell
docker run -d --name lg-stats-pg -e POSTGRES_PASSWORD=devpass -p 55432:5432 postgres:17
$env:LUXGAME_TEST_PG_HOST = '127.0.0.1'; $env:LUXGAME_TEST_PG_PORT = '55432'
$env:LUXGAME_TEST_PG_PASSWORD = 'devpass'; $env:LUXGAME_TEST_PG_CONTAINER = 'lg-stats-pg'
python -m pytest
docker rm -f lg-stats-pg
```
