-- LuxGame statistics schema, migration 0001 (draft for review, phase 05, revision 2).
-- PostgreSQL 17. Applied by Foundry's forward-only migration runner.
--
-- Conventions
--   * Every id is a UUID made by the API (UUIDv7, time ordered). Retried writes reuse the same id.
--   * Every real-world time is timestamptz written in UTC. Hour and day buckets are checked to sit
--     on UTC boundaries; reports use date_trunc(..., 'UTC'), never the session time zone.
--   * sim_seconds is simulation time along a timeline's lineage (numeric, millisecond precision).
--   * seq is the exact order of durable events within one timeline: one counter per timeline,
--     shared by every event table, assigned by the API in the order changes were applied (from 1).
--     Snapshots and branch points name the last seq they include, so what a branch inherits is
--     exact even when several events share one simulation millisecond.
--   * Durations are seconds measured by the API's monotonic clock.
--   * Coordinates are tile units as double precision: no bounds, fractions allowed.
--   * Event tables are append-only: UPDATE is refused by trigger. Deletes happen only through the
--     retention function at the end of this file, and later through account or world deletion.
--   * Every function fixes its own search_path, so it resolves luxgame objects from any
--     connection, whatever that connection's search_path is.
--   * Composite foreign keys keep related rows consistent: an identity belongs to the login's
--     player, a session to the event's player and world, an instruction to the event's timeline.

CREATE SCHEMA luxgame;
SET search_path = luxgame;

-- ---------------------------------------------------------------------------------------------
-- Shared trigger functions
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION forbid_update() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  IF current_setting('luxgame.allow_delete', true) = 'on' AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;

-- ---------------------------------------------------------------------------------------------
-- Identity: players, identities, logins
-- ---------------------------------------------------------------------------------------------

CREATE TABLE players (
  id                    uuid PRIMARY KEY,
  kind                  text NOT NULL CHECK (kind IN ('anonymous', 'registered', 'system')),
  display_name          text CHECK (char_length(display_name) <= 64),
  created_at            timestamptz NOT NULL,
  merged_into_player_id uuid REFERENCES players (id),
  deleted_at            timestamptz,
  CHECK (merged_into_player_id IS DISTINCT FROM id)
);

CREATE TABLE auth_identities (
  id           uuid PRIMARY KEY,
  player_id    uuid NOT NULL REFERENCES players (id),
  provider     text NOT NULL CHECK (provider IN ('browser', 'oidc')),
  issuer       text NOT NULL,   -- 'luxgame:browser', or the OIDC issuer URL
  subject      text NOT NULL,   -- the random browser id, or the OIDC subject
  created_at   timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL,
  UNIQUE (issuer, subject),
  UNIQUE (id, player_id)
);
CREATE INDEX auth_identities_player ON auth_identities (player_id);

CREATE TABLE logins (
  id            uuid PRIMARY KEY,
  player_id     uuid NOT NULL REFERENCES players (id),
  identity_id   uuid NOT NULL,
  occurred_at   timestamptz NOT NULL,
  method        text NOT NULL CHECK (method IN ('anonymous', 'oidc')),
  game_version  text NOT NULL,
  platform      text NOT NULL CHECK (platform IN ('desktop', 'mobile', 'tablet', 'unknown')),
  client_family text CHECK (client_family ~ '^[a-z0-9_-]{1,32}$'),  -- e.g. chrome; never a user agent
  -- The identity used must belong to the player who logged in.
  FOREIGN KEY (identity_id, player_id) REFERENCES auth_identities (id, player_id)
);
CREATE INDEX logins_player_time ON logins (player_id, occurred_at);

-- ---------------------------------------------------------------------------------------------
-- Operations: API process runs
-- ---------------------------------------------------------------------------------------------

CREATE TABLE api_runs (
  id           uuid PRIMARY KEY,
  started_at   timestamptz NOT NULL,
  ended_at     timestamptz,
  end_reason   text CHECK (end_reason IN ('shutdown', 'crash', 'unknown')),
  game_version text NOT NULL,
  git_commit   text,
  host         text,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX api_runs_started ON api_runs (started_at);

-- ---------------------------------------------------------------------------------------------
-- Worlds, timelines, snapshots
-- ---------------------------------------------------------------------------------------------

CREATE TABLE worlds (
  id                   uuid PRIMARY KEY,
  owner_player_id      uuid NOT NULL REFERENCES players (id),
  name                 text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  is_default           boolean NOT NULL DEFAULT false,
  generator            text NOT NULL,   -- e.g. 'meadow-v1'
  seed                 bigint,
  created_at           timestamptz NOT NULL,
  created_by_player_id uuid REFERENCES players (id),
  archived_at          timestamptz
);
CREATE UNIQUE INDEX worlds_one_default ON worlds (is_default) WHERE is_default;
CREATE INDEX worlds_owner ON worlds (owner_player_id);
CREATE INDEX worlds_creator ON worlds (created_by_player_id, created_at);

-- origin:
--   genesis  the first timeline of a world, from the generator.
--   reset    a new root started because the API could not restore state. It inherits nothing:
--            it has no parent and no origin snapshot, and its sim_seconds start at 0.
--   branch   continued from an immutable snapshot of its parent timeline; it inherits the
--            parent's history up to and including event diverged_at_event_seq.
-- Genesis and reset timelines record their starting inventory as 'initial' item events.
CREATE TABLE timelines (
  id                      uuid PRIMARY KEY,
  world_id                uuid NOT NULL REFERENCES worlds (id),
  origin                  text NOT NULL CHECK (origin IN ('genesis', 'reset', 'branch')),
  parent_timeline_id      uuid,
  origin_snapshot_id      uuid,
  diverged_at_sim_seconds numeric(16, 3),
  diverged_at_event_seq   bigint,
  diverged_at             timestamptz,
  name                    text CHECK (char_length(name) <= 64),
  status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dormant', 'archived')),
  created_at              timestamptz NOT NULL,
  created_by_player_id    uuid REFERENCES players (id),
  created_by_api_run_id   uuid REFERENCES api_runs (id),
  UNIQUE (id, world_id),
  FOREIGN KEY (parent_timeline_id, world_id) REFERENCES timelines (id, world_id),
  CHECK (parent_timeline_id IS DISTINCT FROM id),
  CHECK (COALESCE(CASE origin
           WHEN 'branch' THEN parent_timeline_id IS NOT NULL AND origin_snapshot_id IS NOT NULL
                              AND diverged_at_sim_seconds IS NOT NULL AND diverged_at_event_seq IS NOT NULL
                              AND diverged_at IS NOT NULL
           ELSE parent_timeline_id IS NULL AND origin_snapshot_id IS NULL
                AND diverged_at_sim_seconds IS NULL AND diverged_at_event_seq IS NULL AND diverged_at IS NULL
         END, false)),
  CHECK (origin <> 'reset' OR created_by_api_run_id IS NOT NULL)
);
CREATE INDEX timelines_world ON timelines (world_id, created_at);
CREATE INDEX timelines_parent ON timelines (parent_timeline_id) WHERE parent_timeline_id IS NOT NULL;
CREATE UNIQUE INDEX timelines_one_genesis ON timelines (world_id) WHERE origin = 'genesis';

-- Manual saves and automatic snapshots are one kind of restorable state; method records how it
-- was made. event_seq is the last event the snapshot includes (0 when none). Rows are immutable.
CREATE TABLE snapshots (
  id                   uuid PRIMARY KEY,
  world_id             uuid NOT NULL,
  timeline_id          uuid NOT NULL,
  method               text NOT NULL CHECK (method IN ('automatic', 'manual', 'pre_restore')),
  label                text CHECK (char_length(label) <= 64),
  created_by_player_id uuid REFERENCES players (id),
  captured_at          timestamptz NOT NULL,
  sim_seconds          numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  event_seq            bigint NOT NULL CHECK (event_seq >= 0),
  gameplay_seconds     numeric(14, 3) NOT NULL CHECK (gameplay_seconds >= 0),
  game_version         text NOT NULL,
  format               text NOT NULL,          -- 'json+gzip'
  format_version       integer NOT NULL CHECK (format_version > 0),
  storage_uri          text NOT NULL,
  size_bytes           bigint NOT NULL CHECK (size_bytes > 0),
  sha256               bytea NOT NULL CHECK (length(sha256) = 32),
  previous_snapshot_id uuid REFERENCES snapshots (id),
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  UNIQUE (id, timeline_id)
);
CREATE INDEX snapshots_timeline ON snapshots (timeline_id, event_seq);
CREATE TRIGGER snapshots_immutable BEFORE UPDATE OR DELETE ON snapshots
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- A branch's origin snapshot must belong to its parent timeline, and the divergence point must be
-- exactly that snapshot's event boundary and simulation time.
ALTER TABLE timelines
  ADD FOREIGN KEY (origin_snapshot_id, parent_timeline_id) REFERENCES snapshots (id, timeline_id);

CREATE FUNCTION check_branch_point() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
DECLARE
  s snapshots%ROWTYPE;
BEGIN
  IF NEW.origin = 'branch' THEN
    SELECT * INTO s FROM snapshots WHERE id = NEW.origin_snapshot_id;
    IF NOT FOUND
       OR NEW.diverged_at_event_seq IS DISTINCT FROM s.event_seq
       OR NEW.diverged_at_sim_seconds IS DISTINCT FROM s.sim_seconds THEN
      RAISE EXCEPTION 'a branch must diverge exactly at its origin snapshot (event_seq and sim_seconds)'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER timelines_branch_point BEFORE INSERT ON timelines
  FOR EACH ROW EXECUTE FUNCTION check_branch_point();

-- Identity and ancestry never change after creation; only name and status may.
CREATE FUNCTION timelines_fixed_identity() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  IF (NEW.id, NEW.world_id, NEW.origin, NEW.parent_timeline_id, NEW.origin_snapshot_id,
      NEW.diverged_at_sim_seconds, NEW.diverged_at_event_seq, NEW.diverged_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.world_id, OLD.origin, OLD.parent_timeline_id, OLD.origin_snapshot_id,
      OLD.diverged_at_sim_seconds, OLD.diverged_at_event_seq, OLD.diverged_at, OLD.created_at) THEN
    RAISE EXCEPTION 'timeline identity and ancestry are fixed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER timelines_fixed BEFORE UPDATE ON timelines
  FOR EACH ROW EXECUTE FUNCTION timelines_fixed_identity();

-- Each ancestor of a timeline with the point up to which its history is inherited: the last
-- event (upto_event_seq, exact), simulation time (upto_sim_seconds) and the UTC capture time of
-- the snapshot the branch was taken from (upto_captured_at). The timeline itself is returned with
-- all three NULL (all of its own history). Reset timelines have no ancestors.
-- Inherited events of an ancestor are those with seq <= upto_event_seq.
CREATE FUNCTION timeline_lineage(p_timeline uuid)
RETURNS TABLE (timeline_id uuid, depth integer, upto_event_seq bigint, upto_sim_seconds numeric,
               upto_captured_at timestamptz)
LANGUAGE sql STABLE
SET search_path = luxgame, pg_temp AS $$
  WITH RECURSIVE lineage AS (
    SELECT t.id, 0 AS depth, NULL::bigint AS upto_seq, NULL::numeric AS upto, NULL::timestamptz AS upto_at,
           t.parent_timeline_id, t.origin_snapshot_id
      FROM timelines t WHERE t.id = p_timeline
    UNION ALL
    SELECT p.id, l.depth + 1,
           least(l.upto_seq, s.event_seq),
           least(l.upto, s.sim_seconds),
           least(l.upto_at, s.captured_at),
           p.parent_timeline_id, p.origin_snapshot_id
      FROM lineage l
      JOIN snapshots s ON s.id = l.origin_snapshot_id
      JOIN timelines p ON p.id = l.parent_timeline_id
  )
  SELECT id, depth, upto_seq, upto, upto_at FROM lineage
$$;

-- ---------------------------------------------------------------------------------------------
-- Simulation periods: when each timeline was simulated, by which API run
-- ---------------------------------------------------------------------------------------------

CREATE TABLE simulation_periods (
  id                uuid PRIMARY KEY,
  world_id          uuid NOT NULL,
  timeline_id       uuid NOT NULL,
  api_run_id        uuid REFERENCES api_runs (id),   -- NULL only for future offline catch-up
  mode              text NOT NULL CHECK (mode IN ('online', 'offline')),
  started_at        timestamptz NOT NULL,
  checkpoint_at     timestamptz NOT NULL,            -- moved forward every minute while running
  ended_at          timestamptz,
  sim_seconds_start numeric(16, 3) NOT NULL CHECK (sim_seconds_start >= 0),
  sim_seconds_end   numeric(16, 3) NOT NULL,         -- as of checkpoint_at, then at the end
  wall_seconds      numeric(14, 3) NOT NULL CHECK (wall_seconds >= 0),
  end_reason        text CHECK (end_reason IN ('shutdown', 'crash', 'timeline_switch', 'dormant')),
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  CHECK (sim_seconds_end >= sim_seconds_start),
  CHECK (checkpoint_at >= started_at),
  CHECK ((mode = 'online') = (api_run_id IS NOT NULL)),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE INDEX simulation_periods_timeline ON simulation_periods (timeline_id, started_at);
CREATE UNIQUE INDEX simulation_periods_one_open ON simulation_periods (timeline_id) WHERE ended_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- Gameplay sessions, connections and engagement
-- ---------------------------------------------------------------------------------------------
-- A gameplay session belongs to one player and one world. It starts on the player's first
-- connection to the world when none is open, continues through reconnects within 10 minutes,
-- and ends 10 minutes after the last connection closed (ended_at = that last disconnect).
-- Time with no connection is never counted.
--
-- Engagement is measured per player, not per tab: at each moment the player is in the highest
-- state of any of their tabs (active > visible_inactive > background), so several tabs never
-- double-count.
--   active           a tab is visible and had an input within the last 60 s
--   visible_inactive a tab is visible, no recent input (an approximation of watching)
--   background       connected, but no tab is visible
-- connected = active + visible_inactive + background;  visible = active + visible_inactive.

CREATE TABLE gameplay_sessions (
  id                       uuid PRIMARY KEY,
  player_id                uuid NOT NULL REFERENCES players (id),
  world_id                 uuid NOT NULL REFERENCES worlds (id),
  started_at               timestamptz NOT NULL,
  last_seen_at             timestamptz NOT NULL,
  ended_at                 timestamptz,
  end_reason               text CHECK (end_reason IN ('idle_timeout', 'server_stop', 'world_switch', 'recovered')),
  game_version             text NOT NULL,
  platform                 text NOT NULL CHECK (platform IN ('desktop', 'mobile', 'tablet', 'unknown')),
  connection_count         integer NOT NULL DEFAULT 0 CHECK (connection_count >= 0),
  active_seconds           numeric(12, 3) NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  visible_inactive_seconds numeric(12, 3) NOT NULL DEFAULT 0 CHECK (visible_inactive_seconds >= 0),
  background_seconds       numeric(12, 3) NOT NULL DEFAULT 0 CHECK (background_seconds >= 0),
  connected_seconds        numeric(12, 3) GENERATED ALWAYS AS
                             (active_seconds + visible_inactive_seconds + background_seconds) STORED,
  visible_seconds          numeric(12, 3) GENERATED ALWAYS AS
                             (active_seconds + visible_inactive_seconds) STORED,
  UNIQUE (id, world_id),
  UNIQUE (id, player_id, world_id),
  CHECK (last_seen_at >= started_at),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX gameplay_sessions_player ON gameplay_sessions (player_id, started_at);
CREATE INDEX gameplay_sessions_world ON gameplay_sessions (world_id, started_at);
CREATE UNIQUE INDEX gameplay_sessions_one_open ON gameplay_sessions (player_id, world_id) WHERE ended_at IS NULL;

-- One row per WebSocket connection (one per tab and reconnect). Kept 180 days. Nothing durable
-- depends on these rows: session totals and session_hours hold the engagement.
CREATE TABLE connections (
  id              uuid PRIMARY KEY,
  session_id      uuid NOT NULL,
  world_id        uuid NOT NULL,
  timeline_id     uuid NOT NULL,
  api_run_id      uuid NOT NULL REFERENCES api_runs (id),
  tab_id          uuid NOT NULL,          -- random per browser tab (sessionStorage)
  connected_at    timestamptz NOT NULL,
  disconnected_at timestamptz,
  close_code      integer,
  client_version  text,
  FOREIGN KEY (session_id, world_id) REFERENCES gameplay_sessions (id, world_id),
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  CHECK (disconnected_at IS NULL OR disconnected_at >= connected_at)
);
CREATE INDEX connections_session ON connections (session_id, connected_at);
CREATE INDEX connections_time ON connections (connected_at);

-- Engagement per session, timeline and UTC hour. Durable and kept indefinitely: per-timeline
-- engagement never depends on connection rows. The session's world must be the timeline's world.
CREATE TABLE session_hours (
  session_id               uuid NOT NULL,
  world_id                 uuid NOT NULL,
  timeline_id              uuid NOT NULL,
  hour_start               timestamptz NOT NULL CHECK (hour_start = date_trunc('hour', hour_start, 'UTC')),
  active_seconds           real NOT NULL CHECK (active_seconds BETWEEN 0 AND 3600),
  visible_inactive_seconds real NOT NULL CHECK (visible_inactive_seconds BETWEEN 0 AND 3600),
  background_seconds       real NOT NULL CHECK (background_seconds BETWEEN 0 AND 3600),
  PRIMARY KEY (session_id, timeline_id, hour_start),
  FOREIGN KEY (session_id, world_id) REFERENCES gameplay_sessions (id, world_id),
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  CHECK (active_seconds + visible_inactive_seconds + background_seconds <= 3600.5)
);
CREATE INDEX session_hours_timeline ON session_hours (timeline_id, hour_start);

-- ---------------------------------------------------------------------------------------------
-- Durable gameplay events
-- ---------------------------------------------------------------------------------------------
-- Common columns on every event table:
--   id          UUIDv7 made when the change happened; INSERT ... ON CONFLICT (id) DO NOTHING
--   world_id, timeline_id   the timeline where it happened (stored once, never copied to branches)
--   api_run_id  the process that recorded it
--   session_id, player_id   who caused it, when a player did (a session needs its player)
--   occurred_at UTC;  sim_seconds  simulation time;  seq  exact order within the timeline
-- Only successful authoritative changes are recorded, with the quantities actually applied.
--
-- Instructions are recorded in two parts, so nothing waits for an instruction to finish:
--   instructions        written when the instruction is issued (the id every later event uses)
--   instruction_events  written once when it ends, with the outcome
-- Item and world-change events made while an instruction is still running reference the issue
-- row, which the writer always sends first. If an issue row was lost inside a recorded gap, the
-- writer stores later events with instruction_id NULL; the gap already marks the timeline as
-- incomplete.

CREATE TABLE instructions (
  id                     uuid PRIMARY KEY,
  world_id               uuid NOT NULL,
  timeline_id            uuid NOT NULL,
  api_run_id             uuid NOT NULL REFERENCES api_runs (id),
  session_id             uuid,
  player_id              uuid REFERENCES players (id),
  occurred_at            timestamptz NOT NULL,       -- when it was issued
  sim_seconds            numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  seq                    bigint NOT NULL CHECK (seq > 0),
  task_id                text NOT NULL,              -- simulation id, unique within one API run
  task_type              text NOT NULL,
  subject                text,                       -- resource or object kind
  tile_x                 integer,
  tile_y                 integer,
  requested_seconds      real CHECK (requested_seconds >= 0),
  queue_length_at_issue  smallint CHECK (queue_length_at_issue >= 0),
  queue_seconds_at_issue real CHECK (queue_seconds_at_issue >= 0),
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  FOREIGN KEY (session_id, player_id, world_id) REFERENCES gameplay_sessions (id, player_id, world_id),
  CHECK (session_id IS NULL OR player_id IS NOT NULL),
  UNIQUE (api_run_id, task_id),
  UNIQUE (timeline_id, seq),
  UNIQUE (id, timeline_id)
);
CREATE INDEX instructions_type ON instructions (timeline_id, task_type, sim_seconds);
CREATE INDEX instructions_player ON instructions (player_id, occurred_at) WHERE player_id IS NOT NULL;

CREATE TABLE instruction_events (
  id                  uuid PRIMARY KEY,
  instruction_id      uuid NOT NULL UNIQUE,
  world_id            uuid NOT NULL,
  timeline_id         uuid NOT NULL,
  api_run_id          uuid NOT NULL REFERENCES api_runs (id),
  occurred_at         timestamptz NOT NULL,          -- when the instruction ended
  sim_seconds         numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  seq                 bigint NOT NULL CHECK (seq > 0),
  started_sim_seconds numeric(16, 3),
  worked_seconds      real NOT NULL CHECK (worked_seconds >= 0),
  outcome             text NOT NULL CHECK (outcome IN ('completed', 'partial', 'cancelled', 'failed', 'abandoned')),
  end_reason          text CHECK (end_reason IN ('inventory_full', 'target_gone', 'unreachable',
                        'missing_materials', 'cancelled_by_player', 'queue_cleared', 'server_stop')),
  history             jsonb,                         -- the History panel entry, if one was made
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  FOREIGN KEY (instruction_id, timeline_id) REFERENCES instructions (id, timeline_id),
  UNIQUE (timeline_id, seq),
  CHECK (outcome = 'completed' OR end_reason IS NOT NULL)
);
CREATE INDEX instruction_events_timeline_time ON instruction_events (timeline_id, occurred_at);
CREATE INDEX instruction_events_timeline_sim ON instruction_events (timeline_id, sim_seconds);
-- The recent History (latest 100 per timeline) is rebuilt for Redis from this index.
CREATE INDEX instruction_events_history ON instruction_events (timeline_id, occurred_at DESC, id DESC)
  WHERE history IS NOT NULL;

-- An instruction ends after it was issued, and its work started in between.
CREATE FUNCTION check_instruction_end() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
DECLARE
  i instructions%ROWTYPE;
BEGIN
  SELECT * INTO i FROM instructions WHERE id = NEW.instruction_id;
  IF FOUND AND (NEW.sim_seconds < i.sim_seconds OR NEW.occurred_at < i.occurred_at OR NEW.seq <= i.seq
                OR NEW.started_sim_seconds < i.sim_seconds OR NEW.started_sim_seconds > NEW.sim_seconds) THEN
    RAISE EXCEPTION 'instruction % ends before it was issued or started', NEW.instruction_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER instruction_events_order BEFORE INSERT ON instruction_events
  FOR EACH ROW EXECUTE FUNCTION check_instruction_end();

-- Item ledger. 'initial' rows are a root timeline's starting inventory (sim time 0); branches
-- inherit their parent's inventory instead. Every kind must name exactly the ends it should,
-- with ids, and NULL can never satisfy a rule.
CREATE TABLE item_events (
  id             uuid PRIMARY KEY,
  world_id       uuid NOT NULL,
  timeline_id    uuid NOT NULL,
  api_run_id     uuid NOT NULL REFERENCES api_runs (id),
  session_id     uuid,
  player_id      uuid REFERENCES players (id),
  occurred_at    timestamptz NOT NULL,
  sim_seconds    numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  seq            bigint NOT NULL CHECK (seq > 0),
  instruction_id uuid,
  item           text NOT NULL,
  quantity       integer NOT NULL CHECK (quantity > 0),
  kind           text NOT NULL CHECK (kind IN
                   ('initial', 'gathered', 'manufactured', 'consumed', 'transferred', 'dropped', 'collected')),
  category       text GENERATED ALWAYS AS (CASE
                   WHEN kind = 'initial' THEN 'initial'
                   WHEN kind IN ('gathered', 'manufactured') THEN 'production'
                   WHEN kind = 'consumed' THEN 'consumption'
                   ELSE 'transfer' END) STORED,
  purpose        text CHECK (purpose IN ('construction', 'crafting')),
  producer       text NOT NULL DEFAULT 'robot' CHECK (producer IN ('robot', 'machine', 'automation')),
  from_kind      text CHECK (from_kind IN ('robot', 'container', 'pile', 'world')),
  from_id        text,
  to_kind        text CHECK (to_kind IN ('robot', 'container', 'pile')),
  to_id          text,
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  FOREIGN KEY (session_id, player_id, world_id) REFERENCES gameplay_sessions (id, player_id, world_id),
  FOREIGN KEY (instruction_id, timeline_id) REFERENCES instructions (id, timeline_id),
  CHECK (session_id IS NULL OR player_id IS NOT NULL),
  UNIQUE (timeline_id, seq),
  CHECK (COALESCE(CASE kind
    WHEN 'initial'      THEN from_kind IS NULL AND from_id IS NULL
                             AND to_kind IS NOT NULL AND to_id IS NOT NULL
                             AND purpose IS NULL AND instruction_id IS NULL AND sim_seconds = 0
    WHEN 'gathered'     THEN from_kind = 'world' AND from_id IS NOT NULL
                             AND to_kind IS NOT NULL AND to_id IS NOT NULL AND purpose IS NULL
    WHEN 'manufactured' THEN from_kind IS NULL AND from_id IS NULL
                             AND to_kind IS NOT NULL AND to_id IS NOT NULL AND purpose IS NULL
    WHEN 'consumed'     THEN from_kind IN ('robot', 'container') AND from_id IS NOT NULL
                             AND to_kind IS NULL AND to_id IS NULL AND purpose IS NOT NULL
    WHEN 'transferred'  THEN from_kind IN ('robot', 'container') AND from_id IS NOT NULL
                             AND to_kind IN ('robot', 'container') AND to_id IS NOT NULL AND purpose IS NULL
    WHEN 'dropped'      THEN from_kind IN ('robot', 'container') AND from_id IS NOT NULL
                             AND to_kind = 'pile' AND to_id IS NOT NULL AND purpose IS NULL
    WHEN 'collected'    THEN from_kind = 'pile' AND from_id IS NOT NULL
                             AND to_kind IN ('robot', 'container') AND to_id IS NOT NULL AND purpose IS NULL
  END, false))
);
CREATE INDEX item_events_timeline_item ON item_events (timeline_id, item, occurred_at);
CREATE INDEX item_events_timeline_sim ON item_events (timeline_id, sim_seconds);
CREATE INDEX item_events_category ON item_events (timeline_id, category, item);
CREATE INDEX item_events_player ON item_events (player_id, occurred_at) WHERE player_id IS NOT NULL;
CREATE INDEX item_events_instruction ON item_events (instruction_id) WHERE instruction_id IS NOT NULL;

-- Starting inventory belongs to root timelines only.
CREATE FUNCTION check_initial_items() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  IF NEW.kind = 'initial' AND (SELECT origin FROM timelines WHERE id = NEW.timeline_id) = 'branch' THEN
    RAISE EXCEPTION 'a branch inherits its inventory; it cannot record initial items'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_events_initial BEFORE INSERT ON item_events
  FOR EACH ROW EXECUTE FUNCTION check_initial_items();

CREATE TABLE world_change_events (
  id             uuid PRIMARY KEY,
  world_id       uuid NOT NULL,
  timeline_id    uuid NOT NULL,
  api_run_id     uuid NOT NULL REFERENCES api_runs (id),
  session_id     uuid,
  player_id      uuid REFERENCES players (id),
  occurred_at    timestamptz NOT NULL,
  sim_seconds    numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  seq            bigint NOT NULL CHECK (seq > 0),
  instruction_id uuid,
  change         text NOT NULL CHECK (change IN
                   ('constructed', 'placed', 'relocated', 'removed', 'planted', 'terrain_modified')),
  object_kind    text NOT NULL,
  object_id      text,
  from_x         integer,
  from_y         integer,
  to_x           integer,
  to_y           integer,
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  FOREIGN KEY (session_id, player_id, world_id) REFERENCES gameplay_sessions (id, player_id, world_id),
  FOREIGN KEY (instruction_id, timeline_id) REFERENCES instructions (id, timeline_id),
  CHECK (session_id IS NULL OR player_id IS NOT NULL),
  UNIQUE (timeline_id, seq)
);
CREATE INDEX world_change_events_timeline ON world_change_events (timeline_id, change, occurred_at);
CREATE INDEX world_change_events_sim ON world_change_events (timeline_id, sim_seconds);

-- Low-volume events with no columns of their own: inventory_full, transfer_refused,
-- container_configured, storage_approach, history_cleared, animal_called; later
-- upgrade_installed and machine events, without a migration.
CREATE TABLE gameplay_events (
  id          uuid PRIMARY KEY,
  world_id    uuid NOT NULL,
  timeline_id uuid NOT NULL,
  api_run_id  uuid NOT NULL REFERENCES api_runs (id),
  session_id  uuid,
  player_id   uuid REFERENCES players (id),
  occurred_at timestamptz NOT NULL,
  sim_seconds numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  seq         bigint NOT NULL CHECK (seq > 0),
  kind        text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{1,47}$'),
  payload     jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  FOREIGN KEY (session_id, player_id, world_id) REFERENCES gameplay_sessions (id, player_id, world_id),
  CHECK (session_id IS NULL OR player_id IS NOT NULL),
  UNIQUE (timeline_id, seq)
);
CREATE INDEX gameplay_events_timeline ON gameplay_events (timeline_id, kind, occurred_at);

-- Robot position history: a 'start' row when a simulation period begins; a 'sample' every 30 s
-- only if LuxBot moved more than a quarter tile since the last stored row (a stationary robot
-- writes nothing); a 'waypoint' when it reaches a path corner (at most one per 2 s), so trails
-- follow the real route. Coordinates are unbounded doubles in tile units.
CREATE TABLE robot_positions (
  id          uuid PRIMARY KEY,
  world_id    uuid NOT NULL,
  timeline_id uuid NOT NULL,
  api_run_id  uuid NOT NULL REFERENCES api_runs (id),
  session_id  uuid,
  player_id   uuid REFERENCES players (id),
  occurred_at timestamptz NOT NULL,
  sim_seconds numeric(16, 3) NOT NULL CHECK (sim_seconds >= 0),
  seq         bigint NOT NULL CHECK (seq > 0),
  x           double precision NOT NULL CHECK (x = x AND x NOT IN ('Infinity', '-Infinity')),
  y           double precision NOT NULL CHECK (y = y AND y NOT IN ('Infinity', '-Infinity')),
  chunk_x     bigint GENERATED ALWAYS AS (floor(x / 32)::bigint) STORED,
  chunk_y     bigint GENERATED ALWAYS AS (floor(y / 32)::bigint) STORED,
  kind        text NOT NULL CHECK (kind IN ('start', 'sample', 'waypoint')),
  activity    text CHECK (activity IN ('idle', 'moving', 'working')),
  task_id     text,
  task_type   text,
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  FOREIGN KEY (session_id, player_id, world_id) REFERENCES gameplay_sessions (id, player_id, world_id),
  CHECK (session_id IS NULL OR player_id IS NOT NULL),
  UNIQUE (timeline_id, seq)
);
CREATE INDEX robot_positions_timeline ON robot_positions (timeline_id, sim_seconds);
CREATE INDEX robot_positions_chunk ON robot_positions (timeline_id, chunk_x, chunk_y);
CREATE INDEX robot_positions_time ON robot_positions USING brin (occurred_at);

CREATE TRIGGER instructions_append_only BEFORE UPDATE ON instructions
  FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER instruction_events_append_only BEFORE UPDATE ON instruction_events
  FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER item_events_append_only BEFORE UPDATE ON item_events
  FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER world_change_events_append_only BEFORE UPDATE ON world_change_events
  FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER gameplay_events_append_only BEFORE UPDATE ON gameplay_events
  FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER robot_positions_append_only BEFORE UPDATE ON robot_positions
  FOR EACH ROW EXECUTE FUNCTION forbid_update();

-- ---------------------------------------------------------------------------------------------
-- Accumulated metrics (durable; written as absolute values, so retries cannot inflate them)
-- ---------------------------------------------------------------------------------------------
-- Each bucket covers an exact simulation interval [sim_seconds_from, sim_seconds_to). A bucket
-- closes when the UTC hour or the simulation hour changes, and also at every snapshot, so a
-- branch point is always a bucket boundary and inherited metrics are exactly those with
-- sim_seconds_to <= the lineage's upto_sim_seconds. Buckets may be shorter than an hour (later
-- per minute, with no migration), so partial-hour comparisons sum the buckets inside a range.
-- Metric names now: robot.seconds.moving, .working, .idle, .gathering, .crafting, .constructing,
-- robot.distance_tiles, sim.seconds. Later: energy.*, water.*, gas.*, machine.*, logistics.*,
-- network.*, wildlife.*, with no migration.

CREATE TABLE timeline_metrics_hourly (
  timeline_id      uuid NOT NULL REFERENCES timelines (id),
  api_run_id       uuid NOT NULL REFERENCES api_runs (id),
  hour_start       timestamptz NOT NULL CHECK (hour_start = date_trunc('hour', hour_start, 'UTC')),
  sim_seconds_from numeric(16, 3) NOT NULL CHECK (sim_seconds_from >= 0),
  sim_seconds_to   numeric(16, 3) NOT NULL,
  sim_hour         integer GENERATED ALWAYS AS (floor(sim_seconds_from / 3600)::integer) STORED,
  metric           text NOT NULL CHECK (metric ~ '^[a-z][a-z0-9_.]{1,63}$'),
  value            double precision NOT NULL,
  PRIMARY KEY (timeline_id, sim_seconds_from, metric),
  CHECK (sim_seconds_to > sim_seconds_from),
  CHECK (sim_seconds_to <= (floor(sim_seconds_from / 3600) + 1) * 3600)   -- never spans a sim hour
);
CREATE INDEX timeline_metrics_sim ON timeline_metrics_hourly (timeline_id, sim_hour, metric);
CREATE INDEX timeline_metrics_utc ON timeline_metrics_hourly (timeline_id, hour_start);

-- ---------------------------------------------------------------------------------------------
-- Incomplete history: gaps and integrity
-- ---------------------------------------------------------------------------------------------
-- When durable events cannot be kept (memory buffer and spool both full, or the spool volume
-- unavailable), the API keeps a gap record in a small reserved file outside the spool's
-- capacity, and writes it here when PostgreSQL is reachable again. Lost events still used up
-- their seq numbers, so first_lost_seq and last_lost_seq place the gap exactly. A gap that is
-- still open is reported by /api/health.

CREATE TABLE recording_gaps (
  id             uuid PRIMARY KEY,
  api_run_id     uuid NOT NULL REFERENCES api_runs (id),
  world_id       uuid,
  timeline_id    uuid,
  gap_start      timestamptz NOT NULL,
  gap_end        timestamptz,                   -- NULL while still open
  first_lost_seq bigint CHECK (first_lost_seq > 0),
  last_lost_seq  bigint,                        -- NULL while still open
  reason         text NOT NULL CHECK (reason IN ('spool_full', 'spool_unavailable', 'process_crash', 'other')),
  dropped        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(dropped) = 'object'),  -- counts by table
  counts_exact   boolean NOT NULL,              -- false when counts are a lower bound
  recorded_at    timestamptz NOT NULL,
  FOREIGN KEY (timeline_id, world_id) REFERENCES timelines (id, world_id),
  CHECK (timeline_id IS NULL OR world_id IS NOT NULL),
  CHECK (first_lost_seq IS NOT NULL OR last_lost_seq IS NULL),
  CHECK (last_lost_seq IS NULL OR last_lost_seq >= first_lost_seq),
  CHECK (gap_end IS NULL OR gap_end >= gap_start)
);
CREATE INDEX recording_gaps_timeline ON recording_gaps (timeline_id, gap_start);

-- Statistics integrity of each timeline: complete, or incomplete with the number of gaps.
-- Inherited history is checked too: an ancestor's gap counts only if it lost an event at or
-- before the branch point (by seq; by time when the gap has no seq, as after a crash).
CREATE VIEW timeline_integrity AS
SELECT t.id AS timeline_id,
       count(g.id) AS gap_count,
       CASE WHEN count(g.id) = 0 THEN 'complete' ELSE 'incomplete' END AS status
  FROM timelines t
  LEFT JOIN LATERAL timeline_lineage(t.id) l ON true
  LEFT JOIN recording_gaps g ON g.timeline_id = l.timeline_id
        AND (l.upto_event_seq IS NULL
             OR (g.first_lost_seq IS NOT NULL AND g.first_lost_seq <= l.upto_event_seq)
             OR (g.first_lost_seq IS NULL AND g.gap_start <= l.upto_captured_at))
 GROUP BY t.id;

-- ---------------------------------------------------------------------------------------------
-- Operational telemetry (optional; may be dropped under pressure; kept 90 days)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE world_samples (
  timeline_id           uuid NOT NULL REFERENCES timelines (id),
  api_run_id            uuid NOT NULL REFERENCES api_runs (id),
  sampled_at            timestamptz NOT NULL,
  connected_clients     smallint NOT NULL,
  connected_players     smallint NOT NULL,
  queue_length          smallint NOT NULL,
  queue_seconds         real NOT NULL,
  tick_overrun_ms       real,
  pending_events        integer NOT NULL,
  spool_bytes           bigint NOT NULL,
  spool_capacity_bytes  bigint NOT NULL,
  oldest_pending_age_s  real,
  last_db_write_at      timestamptz,
  dropped_events_total  bigint NOT NULL,
  integrity_status      text NOT NULL CHECK (integrity_status IN ('ok', 'buffering', 'spooling', 'degraded')),
  PRIMARY KEY (timeline_id, sampled_at)
);

-- Long-term daily summary of operational samples, written before samples older than 90 days
-- are deleted.
CREATE TABLE operational_daily (
  day                    date NOT NULL,           -- UTC date
  timeline_id            uuid NOT NULL REFERENCES timelines (id),
  samples                integer NOT NULL,
  peak_connected_players smallint NOT NULL,
  avg_connected_players  real NOT NULL,
  peak_pending_events    integer NOT NULL,
  peak_spool_bytes       bigint NOT NULL,
  max_tick_overrun_ms    real,
  degraded_samples       integer NOT NULL,
  PRIMARY KEY (day, timeline_id)
);

-- ---------------------------------------------------------------------------------------------
-- Derived statistics (rebuildable from the tables above; kept indefinitely)
-- ---------------------------------------------------------------------------------------------
-- Recalculation is driven by what arrives, not by event time: every insert into an event table,
-- and every insert or update of session_hours or logins, marks the UTC days, simulation hours and
-- players it touches as dirty, in the same transaction. Events replayed late from the spool
-- therefore mark old buckets for rebuilding. The rebuilder recomputes each dirty bucket from the
-- source tables, replaces its derived rows, and deletes the mark only if marked_at is unchanged
-- since it read it (a mark renewed meanwhile stays for the next pass). A dirty timeline day also
-- means that timeline's totals and milestones are recomputed.

CREATE TABLE derived_dirty_timeline_days (
  timeline_id uuid NOT NULL REFERENCES timelines (id),
  day         date NOT NULL,
  marked_at   timestamptz NOT NULL,
  PRIMARY KEY (timeline_id, day)
);

CREATE TABLE derived_dirty_timeline_sim_hours (
  timeline_id uuid NOT NULL REFERENCES timelines (id),
  sim_hour    integer NOT NULL CHECK (sim_hour >= 0),
  marked_at   timestamptz NOT NULL,
  PRIMARY KEY (timeline_id, sim_hour)
);

CREATE TABLE derived_dirty_player_days (
  player_id uuid NOT NULL REFERENCES players (id),
  day       date NOT NULL,
  marked_at timestamptz NOT NULL,
  PRIMARY KEY (player_id, day)
);

-- Statement-level: one mark per distinct bucket per insert batch.
CREATE FUNCTION mark_events_dirty() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  INSERT INTO derived_dirty_timeline_days (timeline_id, day, marked_at)
  SELECT DISTINCT timeline_id, (occurred_at AT TIME ZONE 'UTC')::date, clock_timestamp() FROM new_rows
  ON CONFLICT (timeline_id, day) DO UPDATE SET marked_at = EXCLUDED.marked_at;
  INSERT INTO derived_dirty_timeline_sim_hours (timeline_id, sim_hour, marked_at)
  SELECT DISTINCT timeline_id, floor(sim_seconds / 3600)::integer, clock_timestamp() FROM new_rows
  ON CONFLICT (timeline_id, sim_hour) DO UPDATE SET marked_at = EXCLUDED.marked_at;
  RETURN NULL;
END $$;

CREATE FUNCTION mark_players_dirty() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  INSERT INTO derived_dirty_player_days (player_id, day, marked_at)
  SELECT DISTINCT player_id, (occurred_at AT TIME ZONE 'UTC')::date, clock_timestamp()
    FROM new_rows WHERE player_id IS NOT NULL
  ON CONFLICT (player_id, day) DO UPDATE SET marked_at = EXCLUDED.marked_at;
  RETURN NULL;
END $$;

CREATE FUNCTION mark_engagement_dirty() RETURNS trigger LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  INSERT INTO derived_dirty_timeline_days (timeline_id, day, marked_at)
  SELECT DISTINCT timeline_id, (hour_start AT TIME ZONE 'UTC')::date, clock_timestamp() FROM new_rows
  ON CONFLICT (timeline_id, day) DO UPDATE SET marked_at = EXCLUDED.marked_at;
  INSERT INTO derived_dirty_player_days (player_id, day, marked_at)
  SELECT DISTINCT s.player_id, (n.hour_start AT TIME ZONE 'UTC')::date, clock_timestamp()
    FROM new_rows n JOIN gameplay_sessions s ON s.id = n.session_id
  ON CONFLICT (player_id, day) DO UPDATE SET marked_at = EXCLUDED.marked_at;
  RETURN NULL;
END $$;

CREATE TRIGGER instructions_dirty AFTER INSERT ON instructions
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_events_dirty();
CREATE TRIGGER instructions_dirty_players AFTER INSERT ON instructions
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_players_dirty();
CREATE TRIGGER instruction_events_dirty AFTER INSERT ON instruction_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_events_dirty();
CREATE TRIGGER item_events_dirty AFTER INSERT ON item_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_events_dirty();
CREATE TRIGGER world_change_events_dirty AFTER INSERT ON world_change_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_events_dirty();
CREATE TRIGGER gameplay_events_dirty AFTER INSERT ON gameplay_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_events_dirty();
CREATE TRIGGER robot_positions_dirty AFTER INSERT ON robot_positions
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_events_dirty();
CREATE TRIGGER logins_dirty AFTER INSERT ON logins
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_players_dirty();
CREATE TRIGGER session_hours_dirty_insert AFTER INSERT ON session_hours
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_engagement_dirty();
CREATE TRIGGER session_hours_dirty_update AFTER UPDATE ON session_hours
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_engagement_dirty();

CREATE TABLE player_daily (
  player_id                uuid NOT NULL REFERENCES players (id),
  day                      date NOT NULL,            -- UTC date
  sessions_started         integer NOT NULL,
  logins                   integer NOT NULL,
  active_seconds           real NOT NULL,
  visible_inactive_seconds real NOT NULL,
  background_seconds       real NOT NULL,
  worlds_played            integer NOT NULL,
  instructions_issued      integer NOT NULL,
  PRIMARY KEY (player_id, day)
);

CREATE TABLE timeline_daily (
  timeline_id              uuid NOT NULL REFERENCES timelines (id),
  day                      date NOT NULL,              -- UTC date
  players                  integer NOT NULL,
  active_seconds           real NOT NULL,              -- from session_hours, never from connections
  visible_inactive_seconds real NOT NULL,
  background_seconds       real NOT NULL,
  instructions_completed   integer NOT NULL,
  instructions_partial     integer NOT NULL,
  instructions_cancelled   integer NOT NULL,
  instructions_failed      integer NOT NULL,
  worked_seconds           real NOT NULL,
  world_changes            integer NOT NULL,
  distance_tiles           real NOT NULL,
  sim_seconds              real NOT NULL,
  PRIMARY KEY (timeline_id, day)
);

-- Per timeline, item, kind and producer, by UTC day.
CREATE TABLE timeline_item_daily (
  timeline_id uuid NOT NULL REFERENCES timelines (id),
  day         date NOT NULL,
  item        text NOT NULL,
  kind        text NOT NULL,
  producer    text NOT NULL,
  quantity    bigint NOT NULL,
  PRIMARY KEY (timeline_id, day, item, kind, producer)
);

CREATE TABLE timeline_sim_hours (
  timeline_id            uuid NOT NULL REFERENCES timelines (id),
  sim_hour               integer NOT NULL,           -- floor(sim_seconds / 3600)
  instructions_completed integer NOT NULL,
  worked_seconds         real NOT NULL,
  items_produced         bigint NOT NULL,
  items_consumed         bigint NOT NULL,
  world_changes          integer NOT NULL,
  distance_tiles         real NOT NULL,
  PRIMARY KEY (timeline_id, sim_hour)
);

-- Owned = initial + produced - consumed on the timeline's own history, and peak_owned is the
-- highest running value in seq order starting from the initial inventory. For a branch, initial
-- is the parent's owned amount at the branch point (seq <= upto_event_seq, via timeline_lineage),
-- so ownership never restarts from zero.
CREATE TABLE timeline_item_totals (
  timeline_id      uuid NOT NULL REFERENCES timelines (id),
  item             text NOT NULL,
  initial          bigint NOT NULL,
  produced         bigint NOT NULL,
  consumed         bigint NOT NULL,
  transferred      bigint NOT NULL,
  owned            bigint NOT NULL,
  peak_owned       bigint NOT NULL,
  peak_sim_seconds numeric(16, 3),
  PRIMARY KEY (timeline_id, item),
  CHECK (owned = initial + produced - consumed),
  CHECK (peak_owned >= owned AND peak_owned >= initial)
);

CREATE TABLE timeline_milestones (
  timeline_id     uuid NOT NULL REFERENCES timelines (id),
  milestone       text NOT NULL,       -- e.g. first_gathered:logs, first_constructed:berry_press
  reached_at      timestamptz NOT NULL,
  sim_seconds     numeric(16, 3) NOT NULL,
  source_event_id uuid NOT NULL,
  PRIMARY KEY (timeline_id, milestone)
);

-- ---------------------------------------------------------------------------------------------
-- Retention (run daily by the API; summaries are written before anything is deleted)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION apply_retention(p_now timestamptz) RETURNS void LANGUAGE plpgsql
SET search_path = luxgame, pg_temp AS $$
BEGIN
  INSERT INTO operational_daily
  SELECT (date_trunc('day', sampled_at, 'UTC') AT TIME ZONE 'UTC')::date, timeline_id, count(*),
         max(connected_players), avg(connected_players), max(pending_events), max(spool_bytes),
         max(tick_overrun_ms), count(*) FILTER (WHERE integrity_status = 'degraded')
    FROM world_samples
   WHERE sampled_at < date_trunc('day', p_now - interval '90 days', 'UTC')
   GROUP BY 1, 2
  ON CONFLICT (day, timeline_id) DO NOTHING;
  DELETE FROM world_samples WHERE sampled_at < date_trunc('day', p_now - interval '90 days', 'UTC');
  -- Sessions and session_hours already hold every statistic that needs connections.
  DELETE FROM connections
   WHERE disconnected_at IS NOT NULL AND disconnected_at < p_now - interval '180 days';
END $$;

-- ---------------------------------------------------------------------------------------------
-- Seed: the system player and the default world. The first API start creates its genesis
-- timeline; later starts that cannot restore state create 'reset' timelines.
-- ---------------------------------------------------------------------------------------------

INSERT INTO players (id, kind, display_name, created_at)
VALUES ('00000000-0000-7000-8000-000000000001', 'system', 'LuxForge', now());

INSERT INTO worlds (id, owner_player_id, name, is_default, generator, created_at)
VALUES ('00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000001',
        'Meadow', true, 'meadow-v1', now());

RESET search_path;
