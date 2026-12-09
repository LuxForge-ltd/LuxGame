"""How each statistics record becomes SQL.

Every statement is idempotent, so a record written twice (a replay after a crash or a lost
commit acknowledgement) changes nothing: events insert ON CONFLICT DO NOTHING, and running
totals are absolute values that only move forward.
"""

from __future__ import annotations

from typing import Any

from psycopg2.extras import Json

_EVENT_COMMON = "id, world_id, timeline_id, api_run_id, session_id, player_id, occurred_at, sim_seconds, seq"


def _cols(fields: str) -> tuple[list[str], str]:
    names = [f.strip() for f in fields.split(",")]
    return names, ", ".join(f"%({n})s" for n in names)


def _insert(table: str, fields: str, conflict: str = "ON CONFLICT DO NOTHING") -> tuple[str, list[str]]:
    names, values = _cols(fields)
    return f"INSERT INTO luxgame.{table} ({', '.join(names)}) VALUES ({values}) {conflict}", names


_SQL: dict[str, tuple[str, list[str]]] = {
    "api_run_start": _insert("api_runs", "id, started_at, game_version, git_commit, host"),
    "player": _insert("players", "id, kind, created_at"),
    "identity": _insert(
        "auth_identities", "id, player_id, provider, issuer, subject, created_at, last_used_at",
        "ON CONFLICT (issuer, subject) DO UPDATE SET last_used_at = "
        "GREATEST(auth_identities.last_used_at, EXCLUDED.last_used_at)"),
    "login": _insert("logins", "id, player_id, identity_id, occurred_at, method, game_version, platform, client_family"),
    "connection_open": _insert(
        "connections", "id, session_id, world_id, timeline_id, api_run_id, tab_id, connected_at, client_version"),
    "instruction": _insert(
        "instructions", f"{_EVENT_COMMON}, task_id, task_type, subject, tile_x, tile_y, requested_seconds, "
        "queue_length_at_issue, queue_seconds_at_issue"),
    "instruction_event": _insert(
        "instruction_events", "id, instruction_id, world_id, timeline_id, api_run_id, occurred_at, sim_seconds, seq, "
        "started_sim_seconds, worked_seconds, outcome, end_reason, history"),
    "item_event": _insert(
        "item_events", f"{_EVENT_COMMON}, instruction_id, item, quantity, kind, purpose, from_kind, from_id, "
        "to_kind, to_id"),
    "world_change": _insert(
        "world_change_events", f"{_EVENT_COMMON}, instruction_id, change, object_kind, object_id, "
        "from_x, from_y, to_x, to_y"),
    "gameplay_event": _insert("gameplay_events", f"{_EVENT_COMMON}, kind, payload"),
    "robot_position": _insert("robot_positions", f"{_EVENT_COMMON}, x, y, kind, activity, task_id, task_type"),
    "session_hours": _insert(
        "session_hours", "session_id, world_id, timeline_id, hour_start, active_seconds, "
        "visible_inactive_seconds, background_seconds",
        "ON CONFLICT (session_id, timeline_id, hour_start) DO UPDATE SET "
        "active_seconds = GREATEST(session_hours.active_seconds, EXCLUDED.active_seconds), "
        "visible_inactive_seconds = GREATEST(session_hours.visible_inactive_seconds, EXCLUDED.visible_inactive_seconds), "
        "background_seconds = GREATEST(session_hours.background_seconds, EXCLUDED.background_seconds)"),
    "simulation_period": _insert(
        "simulation_periods", "id, world_id, timeline_id, api_run_id, started_at, checkpoint_at, ended_at, "
        "sim_seconds_start, sim_seconds_end, wall_seconds, end_reason, mode",
        "ON CONFLICT (id) DO UPDATE SET "
        "checkpoint_at = GREATEST(simulation_periods.checkpoint_at, EXCLUDED.checkpoint_at), "
        "sim_seconds_end = GREATEST(simulation_periods.sim_seconds_end, EXCLUDED.sim_seconds_end), "
        "wall_seconds = GREATEST(simulation_periods.wall_seconds, EXCLUDED.wall_seconds), "
        "ended_at = COALESCE(EXCLUDED.ended_at, simulation_periods.ended_at), "
        "end_reason = COALESCE(EXCLUDED.end_reason, simulation_periods.end_reason)"),
    "world_sample": _insert(
        "world_samples", "timeline_id, api_run_id, sampled_at, connected_clients, connected_players, queue_length, "
        "queue_seconds, tick_overrun_ms, pending_events, spool_bytes, spool_capacity_bytes, oldest_pending_age_s, "
        "last_db_write_at, dropped_events_total, integrity_status"),
}

# A root timeline: 'genesis' for the world's first, 'reset' for every later API start.
_TIMELINE = """
INSERT INTO luxgame.timelines (id, world_id, origin, created_at, created_by_api_run_id)
SELECT %(id)s, %(world_id)s,
       CASE WHEN EXISTS (SELECT 1 FROM luxgame.timelines WHERE world_id = %(world_id)s AND origin = 'genesis')
            THEN 'reset' ELSE 'genesis' END,
       %(created_at)s, %(api_run_id)s
ON CONFLICT (id) DO NOTHING
"""

# Before opening a session, close any session of the same player and world left open by a run
# that stopped without closing it; there can be only one open session per player and world.
_SESSION_OPEN = [
    """UPDATE luxgame.gameplay_sessions SET ended_at = last_seen_at, end_reason = 'recovered'
        WHERE player_id = %(player_id)s AND world_id = %(world_id)s AND ended_at IS NULL AND id <> %(id)s""",
    """INSERT INTO luxgame.gameplay_sessions (id, player_id, world_id, started_at, last_seen_at, game_version, platform)
       VALUES (%(id)s, %(player_id)s, %(world_id)s, %(started_at)s, %(started_at)s, %(game_version)s, %(platform)s)
       ON CONFLICT (id) DO NOTHING""",
]

_SESSION_UPDATE = """
UPDATE luxgame.gameplay_sessions SET
  last_seen_at = GREATEST(last_seen_at, %(last_seen_at)s),
  connection_count = GREATEST(connection_count, %(connection_count)s),
  active_seconds = GREATEST(active_seconds, %(active_seconds)s),
  visible_inactive_seconds = GREATEST(visible_inactive_seconds, %(visible_inactive_seconds)s),
  background_seconds = GREATEST(background_seconds, %(background_seconds)s),
  ended_at = CASE WHEN %(ended_at)s::timestamptz IS NOT NULL AND (ended_at IS NULL OR end_reason = 'recovered')
                  THEN GREATEST(started_at, %(ended_at)s::timestamptz) ELSE ended_at END,
  end_reason = CASE WHEN %(ended_at)s::timestamptz IS NOT NULL AND (ended_at IS NULL OR end_reason = 'recovered')
                    THEN %(end_reason)s ELSE end_reason END
WHERE id = %(id)s
"""

_CONNECTION_CLOSE = """
UPDATE luxgame.connections SET disconnected_at = GREATEST(connected_at, %(disconnected_at)s), close_code = %(close_code)s
 WHERE id = %(id)s AND disconnected_at IS NULL
"""

_API_RUN_END = """
UPDATE luxgame.api_runs SET ended_at = GREATEST(started_at, %(ended_at)s), end_reason = %(end_reason)s
 WHERE id = %(id)s AND (ended_at IS NULL OR end_reason <> 'shutdown')
"""

_METRIC = """
INSERT INTO luxgame.timeline_metrics_hourly
  (timeline_id, api_run_id, hour_start, sim_seconds_from, sim_seconds_to, metric, value)
VALUES (%(timeline_id)s, %(api_run_id)s, %(hour_start)s, %(sim_seconds_from)s, %(sim_seconds_to)s, %(metric)s, %(value)s)
ON CONFLICT (timeline_id, sim_seconds_from, metric) DO UPDATE SET
  value = CASE WHEN EXCLUDED.sim_seconds_to >= timeline_metrics_hourly.sim_seconds_to
               THEN EXCLUDED.value ELSE timeline_metrics_hourly.value END,
  sim_seconds_to = GREATEST(timeline_metrics_hourly.sim_seconds_to, EXCLUDED.sim_seconds_to)
"""

# Metrics are not event rows, so the writer marks the buckets they touch for rebuilding.
_METRIC_DIRTY = [
    """INSERT INTO luxgame.derived_dirty_timeline_days (timeline_id, day, marked_at)
       VALUES (%(timeline_id)s, (%(hour_start)s::timestamptz AT TIME ZONE 'UTC')::date, clock_timestamp())
       ON CONFLICT (timeline_id, day) DO UPDATE SET marked_at = EXCLUDED.marked_at""",
    """INSERT INTO luxgame.derived_dirty_timeline_sim_hours (timeline_id, sim_hour, marked_at)
       VALUES (%(timeline_id)s, floor(%(sim_seconds_from)s::numeric / 3600)::integer, clock_timestamp())
       ON CONFLICT (timeline_id, sim_hour) DO UPDATE SET marked_at = EXCLUDED.marked_at""",
]

GAP_UPSERT = """
INSERT INTO luxgame.recording_gaps
  (id, api_run_id, world_id, timeline_id, gap_start, gap_end, first_lost_seq, last_lost_seq, reason, dropped,
   counts_exact, recorded_at)
VALUES (%(id)s, %(api_run_id)s, %(world_id)s, %(timeline_id)s, %(gap_start)s, %(gap_end)s, %(first_lost_seq)s,
        %(last_lost_seq)s, %(reason)s, %(dropped)s, %(counts_exact)s, now())
ON CONFLICT (id) DO UPDATE SET gap_end = EXCLUDED.gap_end, first_lost_seq = EXCLUDED.first_lost_seq,
  last_lost_seq = EXCLUDED.last_lost_seq, dropped = EXCLUDED.dropped, counts_exact = EXCLUDED.counts_exact
"""


def write(cur: Any, record: dict[str, Any]) -> None:
    """Execute the statements for one record on an open cursor (inside the caller's transaction)."""
    op = record["op"]
    if op in _SQL:
        sql, names = _SQL[op]
        params = {n: record.get(n) for n in names}
        if op == "simulation_period":
            params["mode"] = "online"
        for key in ("history", "payload"):
            if key in params and params[key] is not None:
                params[key] = Json(params[key])
        cur.execute(sql, params)
    elif op == "timeline":
        cur.execute(_TIMELINE, record)
    elif op == "session_open":
        for sql in _SESSION_OPEN:
            cur.execute(sql, record)
    elif op == "session_update":
        cur.execute(_SESSION_UPDATE, record)
    elif op == "connection_close":
        cur.execute(_CONNECTION_CLOSE, record)
    elif op == "api_run_end":
        cur.execute(_API_RUN_END, record)
    elif op == "metrics":
        for metric, value in sorted(record["values"].items()):
            cur.execute(_METRIC, {**record, "metric": metric, "value": value})
        for sql in _METRIC_DIRTY:
            cur.execute(sql, record)
    else:
        raise ValueError(f"unknown statistics record {op!r}")


# Runs left open by a process that stopped without a clean shutdown (a crash or a kill). Their
# events up to the last spool flush are kept; anything after it is unknown, so each one records a
# process_crash gap with no seq range and inexact counts.
RECOVER_CRASHED_RUNS = """
WITH crashed AS (
  SELECT r.id, COALESCE(max(p.checkpoint_at), r.started_at) AS last_seen
    FROM luxgame.api_runs r
    LEFT JOIN luxgame.simulation_periods p ON p.api_run_id = r.id
   WHERE r.ended_at IS NULL AND r.id <> %(current)s
   GROUP BY r.id
), runs AS (
  UPDATE luxgame.api_runs r SET ended_at = GREATEST(r.started_at, c.last_seen), end_reason = 'crash'
    FROM crashed c WHERE r.id = c.id RETURNING r.id
), periods AS (
  UPDATE luxgame.simulation_periods p SET ended_at = p.checkpoint_at, end_reason = 'crash'
   WHERE p.ended_at IS NULL AND p.api_run_id IN (SELECT id FROM crashed) RETURNING p.id, p.api_run_id,
         p.world_id, p.timeline_id, p.checkpoint_at
), gaps AS (
  INSERT INTO luxgame.recording_gaps (id, api_run_id, world_id, timeline_id, gap_start, gap_end, reason, dropped,
                                      counts_exact, recorded_at)
  SELECT gen_random_uuid(), api_run_id, world_id, timeline_id, checkpoint_at, checkpoint_at, 'process_crash',
         '{}'::jsonb, false, now()
    FROM periods
  RETURNING id
), conns AS (
  UPDATE luxgame.connections c SET disconnected_at = GREATEST(c.connected_at, cr.last_seen)
    FROM crashed cr WHERE c.api_run_id = cr.id AND c.disconnected_at IS NULL RETURNING c.id
)
UPDATE luxgame.gameplay_sessions s SET ended_at = s.last_seen_at, end_reason = 'recovered'
 WHERE s.ended_at IS NULL
   AND EXISTS (SELECT 1 FROM luxgame.connections c
                WHERE c.session_id = s.id AND c.api_run_id IN (SELECT id FROM crashed))
"""
