"""Rebuilding derived statistics for dirty buckets.

Inserts into the source tables mark the UTC days, simulation hours and players they touch (see
the migration). Each pass recomputes up to LIMIT marked buckets from the source tables, replaces
their derived rows, and deletes a mark only if its marked_at is unchanged since it was read, so a
mark renewed meanwhile (a late replay) stays for the next pass. A dirty timeline day also means
that timeline's item totals and milestones are recomputed.
"""

from __future__ import annotations

from typing import Any

LIMIT = 200

_TIMELINE_DAY = """
WITH bounds AS (
  SELECT %(t)s::uuid AS t, (%(d)s::date)::timestamp AT TIME ZONE 'UTC' AS lo,
         ((%(d)s::date) + 1)::timestamp AT TIME ZONE 'UTC' AS hi
), eng AS (
  SELECT count(DISTINCT s.player_id) AS players,
         coalesce(sum(h.active_seconds), 0) AS a, coalesce(sum(h.visible_inactive_seconds), 0) AS v,
         coalesce(sum(h.background_seconds), 0) AS b
    FROM luxgame.session_hours h JOIN luxgame.gameplay_sessions s ON s.id = h.session_id, bounds
   WHERE h.timeline_id = bounds.t AND h.hour_start >= bounds.lo AND h.hour_start < bounds.hi
), ins AS (
  SELECT count(*) FILTER (WHERE outcome = 'completed') AS completed,
         count(*) FILTER (WHERE outcome = 'partial') AS partial,
         count(*) FILTER (WHERE outcome = 'cancelled') AS cancelled,
         count(*) FILTER (WHERE outcome = 'failed') AS failed,
         coalesce(sum(worked_seconds), 0) AS worked
    FROM luxgame.instruction_events e, bounds
   WHERE e.timeline_id = bounds.t AND e.occurred_at >= bounds.lo AND e.occurred_at < bounds.hi
), wc AS (
  SELECT count(*) AS n FROM luxgame.world_change_events w, bounds
   WHERE w.timeline_id = bounds.t AND w.occurred_at >= bounds.lo AND w.occurred_at < bounds.hi
), m AS (
  SELECT coalesce(sum(value) FILTER (WHERE metric = 'robot.distance_tiles'), 0) AS distance,
         coalesce(sum(value) FILTER (WHERE metric = 'sim.seconds'), 0) AS sim
    FROM luxgame.timeline_metrics_hourly x, bounds
   WHERE x.timeline_id = bounds.t AND x.hour_start >= bounds.lo AND x.hour_start < bounds.hi
)
INSERT INTO luxgame.timeline_daily
  (timeline_id, day, players, active_seconds, visible_inactive_seconds, background_seconds,
   instructions_completed, instructions_partial, instructions_cancelled, instructions_failed,
   worked_seconds, world_changes, distance_tiles, sim_seconds)
SELECT %(t)s, %(d)s, eng.players, eng.a, eng.v, eng.b, ins.completed, ins.partial, ins.cancelled, ins.failed,
       ins.worked, wc.n, m.distance, m.sim
  FROM eng, ins, wc, m
ON CONFLICT (timeline_id, day) DO UPDATE SET
  players = EXCLUDED.players, active_seconds = EXCLUDED.active_seconds,
  visible_inactive_seconds = EXCLUDED.visible_inactive_seconds, background_seconds = EXCLUDED.background_seconds,
  instructions_completed = EXCLUDED.instructions_completed, instructions_partial = EXCLUDED.instructions_partial,
  instructions_cancelled = EXCLUDED.instructions_cancelled, instructions_failed = EXCLUDED.instructions_failed,
  worked_seconds = EXCLUDED.worked_seconds, world_changes = EXCLUDED.world_changes,
  distance_tiles = EXCLUDED.distance_tiles, sim_seconds = EXCLUDED.sim_seconds
"""

_TIMELINE_ITEM_DAY = [
    "DELETE FROM luxgame.timeline_item_daily WHERE timeline_id = %(t)s AND day = %(d)s",
    """INSERT INTO luxgame.timeline_item_daily (timeline_id, day, item, kind, producer, quantity)
       SELECT timeline_id, %(d)s, item, kind, producer, sum(quantity)
         FROM luxgame.item_events
        WHERE timeline_id = %(t)s
          AND occurred_at >= (%(d)s::date)::timestamp AT TIME ZONE 'UTC'
          AND occurred_at < ((%(d)s::date) + 1)::timestamp AT TIME ZONE 'UTC'
        GROUP BY timeline_id, item, kind, producer""",
]

_SIM_HOUR = """
WITH ins AS (
  SELECT count(*) FILTER (WHERE outcome = 'completed') AS completed, coalesce(sum(worked_seconds), 0) AS worked
    FROM luxgame.instruction_events
   WHERE timeline_id = %(t)s AND sim_seconds >= %(h)s * 3600 AND sim_seconds < (%(h)s + 1) * 3600
), items AS (
  SELECT coalesce(sum(quantity) FILTER (WHERE category = 'production'), 0) AS produced,
         coalesce(sum(quantity) FILTER (WHERE category = 'consumption'), 0) AS consumed
    FROM luxgame.item_events
   WHERE timeline_id = %(t)s AND sim_seconds >= %(h)s * 3600 AND sim_seconds < (%(h)s + 1) * 3600
), wc AS (
  SELECT count(*) AS n FROM luxgame.world_change_events
   WHERE timeline_id = %(t)s AND sim_seconds >= %(h)s * 3600 AND sim_seconds < (%(h)s + 1) * 3600
), m AS (
  SELECT coalesce(sum(value), 0) AS distance FROM luxgame.timeline_metrics_hourly
   WHERE timeline_id = %(t)s AND sim_hour = %(h)s AND metric = 'robot.distance_tiles'
)
INSERT INTO luxgame.timeline_sim_hours
  (timeline_id, sim_hour, instructions_completed, worked_seconds, items_produced, items_consumed,
   world_changes, distance_tiles)
SELECT %(t)s, %(h)s, ins.completed, ins.worked, items.produced, items.consumed, wc.n, m.distance
  FROM ins, items, wc, m
ON CONFLICT (timeline_id, sim_hour) DO UPDATE SET
  instructions_completed = EXCLUDED.instructions_completed, worked_seconds = EXCLUDED.worked_seconds,
  items_produced = EXCLUDED.items_produced, items_consumed = EXCLUDED.items_consumed,
  world_changes = EXCLUDED.world_changes, distance_tiles = EXCLUDED.distance_tiles
"""

_PLAYER_DAY = """
WITH bounds AS (
  SELECT (%(d)s::date)::timestamp AT TIME ZONE 'UTC' AS lo, ((%(d)s::date) + 1)::timestamp AT TIME ZONE 'UTC' AS hi
), sess AS (
  SELECT count(*) AS n FROM luxgame.gameplay_sessions s, bounds
   WHERE s.player_id = %(p)s AND s.started_at >= bounds.lo AND s.started_at < bounds.hi
), lg AS (
  SELECT count(*) AS n FROM luxgame.logins l, bounds
   WHERE l.player_id = %(p)s AND l.occurred_at >= bounds.lo AND l.occurred_at < bounds.hi
), eng AS (
  SELECT coalesce(sum(h.active_seconds), 0) AS a, coalesce(sum(h.visible_inactive_seconds), 0) AS v,
         coalesce(sum(h.background_seconds), 0) AS b, count(DISTINCT h.world_id) AS worlds
    FROM luxgame.session_hours h JOIN luxgame.gameplay_sessions s ON s.id = h.session_id, bounds
   WHERE s.player_id = %(p)s AND h.hour_start >= bounds.lo AND h.hour_start < bounds.hi
), ins AS (
  SELECT count(*) AS n FROM luxgame.instructions i, bounds
   WHERE i.player_id = %(p)s AND i.occurred_at >= bounds.lo AND i.occurred_at < bounds.hi
)
INSERT INTO luxgame.player_daily
  (player_id, day, sessions_started, logins, active_seconds, visible_inactive_seconds, background_seconds,
   worlds_played, instructions_issued)
SELECT %(p)s, %(d)s, sess.n, lg.n, eng.a, eng.v, eng.b, eng.worlds, ins.n FROM sess, lg, eng, ins
ON CONFLICT (player_id, day) DO UPDATE SET
  sessions_started = EXCLUDED.sessions_started, logins = EXCLUDED.logins,
  active_seconds = EXCLUDED.active_seconds, visible_inactive_seconds = EXCLUDED.visible_inactive_seconds,
  background_seconds = EXCLUDED.background_seconds, worlds_played = EXCLUDED.worlds_played,
  instructions_issued = EXCLUDED.instructions_issued
"""

# Ownership per item: initial (a root's 'initial' rows, or for a branch the ancestors' owned amount
# at the branch point), then the running total of production minus consumption in seq order.
_ITEM_TOTALS = [
    "DELETE FROM luxgame.timeline_item_totals WHERE timeline_id = %(t)s",
    """
WITH lineage AS (SELECT * FROM luxgame.timeline_lineage(%(t)s)),
inherited AS (
  SELECT e.item, sum(CASE e.category WHEN 'consumption' THEN -e.quantity WHEN 'transfer' THEN 0
                                     ELSE e.quantity END) AS qty
    FROM lineage l JOIN luxgame.item_events e ON e.timeline_id = l.timeline_id
   WHERE l.depth > 0 AND e.seq <= l.upto_event_seq
   GROUP BY e.item
),
own AS (
  SELECT item, seq, sim_seconds,
         CASE category WHEN 'production' THEN quantity WHEN 'consumption' THEN -quantity ELSE 0 END AS delta,
         category, quantity
    FROM luxgame.item_events WHERE timeline_id = %(t)s
),
items AS (SELECT item FROM own UNION SELECT item FROM inherited),
base AS (
  SELECT i.item,
         coalesce((SELECT qty FROM inherited x WHERE x.item = i.item), 0)
           + coalesce((SELECT sum(quantity) FROM own o WHERE o.item = i.item AND o.category = 'initial'), 0) AS initial
    FROM items i
),
running AS (
  SELECT o.item, o.seq, o.sim_seconds,
         b.initial + sum(o.delta) OVER (PARTITION BY o.item ORDER BY o.seq) AS level
    FROM own o JOIN base b USING (item)
   WHERE o.category IN ('production', 'consumption')
),
peaks AS (
  SELECT DISTINCT ON (item) item, level AS peak, sim_seconds AS peak_at
    FROM running ORDER BY item, level DESC, seq
)
INSERT INTO luxgame.timeline_item_totals
  (timeline_id, item, initial, produced, consumed, transferred, owned, peak_owned, peak_sim_seconds)
SELECT %(t)s, b.item, b.initial,
       coalesce(sum(o.quantity) FILTER (WHERE o.category = 'production'), 0),
       coalesce(sum(o.quantity) FILTER (WHERE o.category = 'consumption'), 0),
       coalesce(sum(o.quantity) FILTER (WHERE o.category = 'transfer'), 0),
       b.initial + coalesce(sum(o.delta), 0),
       GREATEST(b.initial, b.initial + coalesce(sum(o.delta), 0), coalesce(max(p.peak), b.initial)),
       CASE WHEN coalesce(max(p.peak), b.initial) > b.initial THEN max(p.peak_at) ELSE NULL END
  FROM base b
  LEFT JOIN own o ON o.item = b.item
  LEFT JOIN peaks p ON p.item = b.item
 GROUP BY b.item, b.initial
""",
]

_MILESTONES = [
    "DELETE FROM luxgame.timeline_milestones WHERE timeline_id = %(t)s",
    """
INSERT INTO luxgame.timeline_milestones (timeline_id, milestone, reached_at, sim_seconds, source_event_id)
SELECT DISTINCT ON (milestone) %(t)s, milestone, occurred_at, sim_seconds, id FROM (
  SELECT 'first_' || kind || ':' || item AS milestone, occurred_at, sim_seconds, id, seq
    FROM luxgame.item_events WHERE timeline_id = %(t)s AND kind IN ('gathered', 'manufactured')
  UNION ALL
  SELECT 'first_' || change || ':' || object_kind, occurred_at, sim_seconds, id, seq
    FROM luxgame.world_change_events WHERE timeline_id = %(t)s AND change IN ('constructed', 'placed')
) m
ORDER BY milestone, seq
""",
]


def rebuild(conn: Any, limit: int = LIMIT) -> int:
    """One pass over dirty marks; returns how many buckets were rebuilt."""
    done = 0
    timelines: set[str] = set()
    with conn.cursor() as cur:
        cur.execute("SELECT timeline_id, day, marked_at FROM luxgame.derived_dirty_timeline_days "
                    "ORDER BY marked_at LIMIT %s", (limit,))
        for t, d, marked in cur.fetchall():
            params = {"t": t, "d": d}
            cur.execute(_TIMELINE_DAY, params)
            for sql in _TIMELINE_ITEM_DAY:
                cur.execute(sql, params)
            cur.execute("DELETE FROM luxgame.derived_dirty_timeline_days "
                        "WHERE timeline_id = %s AND day = %s AND marked_at = %s", (t, d, marked))
            timelines.add(t)
            done += 1
        conn.commit()

        for t in sorted(timelines):
            for sql in _ITEM_TOTALS + _MILESTONES:
                cur.execute(sql, {"t": t})
            conn.commit()

        cur.execute("SELECT timeline_id, sim_hour, marked_at FROM luxgame.derived_dirty_timeline_sim_hours "
                    "ORDER BY marked_at LIMIT %s", (limit,))
        for t, h, marked in cur.fetchall():
            cur.execute(_SIM_HOUR, {"t": t, "h": h})
            cur.execute("DELETE FROM luxgame.derived_dirty_timeline_sim_hours "
                        "WHERE timeline_id = %s AND sim_hour = %s AND marked_at = %s", (t, h, marked))
            done += 1
        conn.commit()

        cur.execute("SELECT player_id, day, marked_at FROM luxgame.derived_dirty_player_days "
                    "ORDER BY marked_at LIMIT %s", (limit,))
        for p, d, marked in cur.fetchall():
            cur.execute(_PLAYER_DAY, {"p": p, "d": d})
            cur.execute("DELETE FROM luxgame.derived_dirty_player_days "
                        "WHERE player_id = %s AND day = %s AND marked_at = %s", (p, d, marked))
            done += 1
        conn.commit()
    return done
