"""Game statistics: recording what happens in the simulation into PostgreSQL.

Nothing here may slow down or interrupt gameplay. The simulation calls the recorder, which only
builds small records and hands them to a bounded memory buffer. Background threads move them to
a durable disk spool and from there into PostgreSQL. When PostgreSQL or the disk is unavailable
the game keeps running; the gap in the statistics is recorded and shown in /api/health.

- ``recorder``    records events from the simulation (instructions, items, world changes,
                  robot positions, accumulated metrics) and sessions from the WebSocket layer.
- ``engagement``  per-player engagement from client heartbeats, without double-counting tabs.
- ``spool``       the durable JSON-lines spool and the reserved gap log.
- ``writer``      the background pipeline: memory buffer to spool to PostgreSQL, with replay.
- ``sink``        how each record becomes SQL.
- ``aggregate``   rebuilding derived statistics for dirty buckets, and retention.
- ``schema``      the Foundry forward-only migration runner for ``migrations/``.
- ``service``     wiring used by ``backend.main``.
"""
