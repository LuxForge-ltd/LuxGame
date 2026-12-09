-- Targeted tests for 0001_statistics.sql revision 2. Run with psql -v ON_ERROR_STOP=1 after the
-- migration has been applied by a superuser. Tests run as an ordinary application role whose
-- search_path does not include luxgame and puts a hostile schema first.
\set QUIET 1
\pset pager off

-- Setup as the migration owner
CREATE ROLE luxgame_app LOGIN;
GRANT USAGE ON SCHEMA luxgame TO luxgame_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA luxgame TO luxgame_app;
CREATE SCHEMA evil;
CREATE TABLE evil.snapshots (id uuid, sim_seconds numeric, event_seq bigint);   -- decoy objects
CREATE TABLE evil.timelines (id uuid, origin text);
CREATE TABLE evil.instructions (id uuid);
GRANT USAGE ON SCHEMA evil TO luxgame_app;
GRANT SELECT ON ALL TABLES IN SCHEMA evil TO luxgame_app;

SET ROLE luxgame_app;
SET search_path = evil, public;

CREATE TABLE pg_temp.results (n serial, area text, label text, ok boolean, detail text);
CREATE FUNCTION pg_temp.must_fail(area text, label text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    RAISE EXCEPTION 'UNEXPECTED_SUCCESS';
  EXCEPTION WHEN others THEN
    INSERT INTO pg_temp.results (area, label, ok, detail)
    VALUES (area, label, SQLERRM <> 'UNEXPECTED_SUCCESS', SQLERRM);
  END;
END $$;
CREATE FUNCTION pg_temp.must_pass(area text, label text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  INSERT INTO pg_temp.results (area, label, ok, detail) VALUES (area, label, true, 'ok');
EXCEPTION WHEN others THEN
  INSERT INTO pg_temp.results (area, label, ok, detail) VALUES (area, label, false, SQLERRM);
END $$;
CREATE FUNCTION pg_temp.expect(area text, label text, got text, want text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO pg_temp.results (area, label, ok, detail)
  VALUES (area, label, got IS NOT DISTINCT FROM want, 'got ' || coalesce(got, 'NULL') || ', want ' || coalesce(want, 'NULL'));
$$;
CREATE FUNCTION pg_temp.u(prefix text, n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (prefix || '000000-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- Fixed ids: W world, W2 other world, R run, TG genesis, TB branch, TR reset, TX genesis of W2
\set W  '''00000000-0000-7000-8000-000000000002'''
\set W2 '''00000000-0000-7000-8000-0000000000aa'''
\set R  '''10000000-0000-7000-8000-000000000001'''
\set TG '''20000000-0000-7000-8000-000000000001'''
\set TB '''20000000-0000-7000-8000-000000000002'''
\set TR '''20000000-0000-7000-8000-000000000003'''
\set TX '''20000000-0000-7000-8000-000000000004'''
\set SN '''30000000-0000-7000-8000-000000000001'''
\set P1 '''50000000-0000-7000-8000-000000000001'''
\set P2 '''50000000-0000-7000-8000-000000000002'''
\set I1 '''51000000-0000-7000-8000-000000000001'''
\set I2 '''51000000-0000-7000-8000-000000000002'''
\set S1 '''60000000-0000-7000-8000-000000000001'''
\set S2 '''60000000-0000-7000-8000-000000000002'''
\set S3 '''60000000-0000-7000-8000-000000000003'''
\set IN1 '''80000000-0000-7000-8000-000000000001'''

-- Item event helper (all columns explicit; NULL where not given)
CREATE FUNCTION pg_temp.item(n int, tl uuid, seq bigint, sim numeric, kind text, item text, qty int,
  fk text, fid text, tk text, tid text, purpose text DEFAULT NULL, instr uuid DEFAULT NULL,
  sess uuid DEFAULT NULL, pl uuid DEFAULT NULL, wo uuid DEFAULT '00000000-0000-7000-8000-000000000002',
  occ timestamptz DEFAULT '2026-12-09T10:30Z') RETURNS void LANGUAGE sql AS $$
  INSERT INTO luxgame.item_events (id, world_id, timeline_id, api_run_id, session_id, player_id, occurred_at,
    sim_seconds, seq, instruction_id, item, quantity, kind, purpose, from_kind, from_id, to_kind, to_id)
  VALUES (pg_temp.u('40', n), wo, tl, '10000000-0000-7000-8000-000000000001', sess, pl, occ, sim, seq, instr,
    item, qty, kind, purpose, fk, fid, tk, tid)
  ON CONFLICT (id) DO NOTHING $$;

-- Base data
INSERT INTO luxgame.api_runs VALUES (:R, '2026-12-09T09:00Z', NULL, NULL, '0.0.5', NULL, NULL);
INSERT INTO luxgame.worlds (id, owner_player_id, name, generator, created_at)
VALUES (:W2, '00000000-0000-7000-8000-000000000001', 'Other', 'meadow-v1', now());
INSERT INTO luxgame.players VALUES (:P1, 'anonymous', NULL, now(), NULL, NULL), (:P2, 'anonymous', NULL, now(), NULL, NULL);
INSERT INTO luxgame.auth_identities VALUES
  (:I1, :P1, 'browser', 'luxgame:browser', 'b1', now(), now()),
  (:I2, :P2, 'browser', 'luxgame:browser', 'b2', now(), now());
INSERT INTO luxgame.gameplay_sessions (id, player_id, world_id, started_at, last_seen_at, game_version, platform) VALUES
  (:S1, :P1, :W, '2026-12-09T10:00Z', '2026-12-09T10:30Z', '0.0.5', 'desktop'),
  (:S2, :P2, :W, '2026-12-09T10:00Z', '2026-12-09T10:30Z', '0.0.5', 'mobile'),
  (:S3, :P1, :W2, '2026-12-09T10:00Z', '2026-12-09T10:30Z', '0.0.5', 'desktop');

-- =============================================================================================
-- 1. Functions resolve luxgame objects from an ordinary connection (search_path = evil, public)
-- =============================================================================================
SELECT pg_temp.must_pass('1 search_path', 'genesis timeline insert (branch-point trigger runs)', format(
  $q$INSERT INTO luxgame.timelines (id, world_id, origin, created_at, created_by_api_run_id)
     VALUES (%L, %L, 'genesis', '2026-12-09T09:00Z', %L)$q$, :TG, :W, :R));
SELECT pg_temp.must_pass('1 search_path', 'genesis of the other world', format(
  $q$INSERT INTO luxgame.timelines (id, world_id, origin, created_at) VALUES (%L, %L, 'genesis', now())$q$, :TX, :W2));
SELECT pg_temp.must_pass('1 search_path', 'reset root', format(
  $q$INSERT INTO luxgame.timelines (id, world_id, origin, created_at, created_by_api_run_id)
     VALUES (%L, %L, 'reset', '2026-12-09T13:00Z', %L)$q$, :TR, :W, :R));

-- Timeline TG history. seq 5 and 6 share sim time 1800; the snapshot boundary is seq 5.
SELECT pg_temp.must_pass('8 active instruction', 'initial inventory 10 logs (seq 1)',
  format($q$SELECT pg_temp.item(1, %L, 1, 0, 'initial', 'logs', 10, NULL, NULL, 'robot', 'luxbot')$q$, :TG));
SELECT pg_temp.must_pass('8 active instruction', 'instruction issued (seq 2)', format(
  $q$INSERT INTO luxgame.instructions (id, world_id, timeline_id, api_run_id, session_id, player_id, occurred_at,
       sim_seconds, seq, task_id, task_type, subject, tile_x, tile_y)
     VALUES (%L, %L, %L, %L, %L, %L, '2026-12-09T10:20Z', 100, 2, 'task-1', 'gather', 'tree', 12, 12)$q$,
  :IN1, :W, :TG, :R, :S1, :P1));
SELECT pg_temp.must_pass('8 active instruction', 'item gathered while the instruction is running, before any completion row (seq 3)',
  format($q$SELECT pg_temp.item(2, %L, 3, 105, 'gathered', 'logs', 4, 'world', 'tree_1', 'robot', 'luxbot',
           NULL, %L, %L, %L, occ => '2026-12-09T10:21Z')$q$, :TG, :IN1, :S1, :P1));
SELECT pg_temp.expect('8 active instruction', 'no completion row exists yet',
  (SELECT count(*)::text FROM luxgame.instruction_events WHERE instruction_id = :IN1), '0');
SELECT pg_temp.must_fail('8 active instruction', 'completion that ends before it was issued', format(
  $q$INSERT INTO luxgame.instruction_events (id, instruction_id, world_id, timeline_id, api_run_id, occurred_at,
       sim_seconds, seq, worked_seconds, outcome) VALUES (%L, %L, %L, %L, %L, '2026-12-09T10:22Z', 90, 4, 5, 'completed')$q$,
  pg_temp.u('81', 9), :IN1, :W, :TG, :R));
SELECT pg_temp.must_fail('8 active instruction', 'completion with a seq before the issue', format(
  $q$INSERT INTO luxgame.instruction_events (id, instruction_id, world_id, timeline_id, api_run_id, occurred_at,
       sim_seconds, seq, worked_seconds, outcome) VALUES (%L, %L, %L, %L, %L, '2026-12-09T10:22Z', 110, 1, 5, 'completed')$q$,
  pg_temp.u('81', 8), :IN1, :W, :TG, :R));
SELECT pg_temp.must_pass('8 active instruction', 'completion row written later (seq 4)', format(
  $q$INSERT INTO luxgame.instruction_events (id, instruction_id, world_id, timeline_id, api_run_id, occurred_at,
       sim_seconds, seq, started_sim_seconds, worked_seconds, outcome, history)
     VALUES (%L, %L, %L, %L, %L, '2026-12-09T10:22Z', 110, 4, 101, 5, 'completed', '{"text":"Gathered 4 logs"}')$q$,
  pg_temp.u('81', 1), :IN1, :W, :TG, :R));
SELECT pg_temp.must_fail('8 active instruction', 'a second completion for the same instruction', format(
  $q$INSERT INTO luxgame.instruction_events (id, instruction_id, world_id, timeline_id, api_run_id, occurred_at,
       sim_seconds, seq, worked_seconds, outcome) VALUES (%L, %L, %L, %L, %L, '2026-12-09T10:23Z', 120, 9, 5, 'completed')$q$,
  pg_temp.u('81', 2), :IN1, :W, :TG, :R));
SELECT pg_temp.must_pass('3 initial inventory', 'consume 12 logs for crafting (seq 5)',
  format($q$SELECT pg_temp.item(3, %L, 5, 1800, 'consumed', 'logs', 12, 'robot', 'luxbot', NULL, NULL, 'crafting',
           occ => '2026-12-09T10:40Z')$q$, :TG));
SELECT pg_temp.must_pass('5 event boundary', 'gather 1 log at the same sim millisecond (seq 6)',
  format($q$SELECT pg_temp.item(4, %L, 6, 1800, 'gathered', 'logs', 1, 'world', 'tree_2', 'robot', 'luxbot',
           occ => '2026-12-09T10:40Z')$q$, :TG));
SELECT pg_temp.must_pass('1 search_path', 'snapshot at sim 1800 including events up to seq 5', format(
  $q$INSERT INTO luxgame.snapshots VALUES (%L, %L, %L, 'automatic', NULL, NULL, '2026-12-09T10:40Z', 1800, 5, 1800,
     '0.0.5', 'json+gzip', 1, 'file:///s1', 100, decode(repeat('ab', 32), 'hex'), NULL)$q$, :SN, :W, :TG));
SELECT pg_temp.must_pass('1 search_path', 'branch at the snapshot (trigger reads luxgame.snapshots, not evil.snapshots)', format(
  $q$INSERT INTO luxgame.timelines (id, world_id, origin, parent_timeline_id, origin_snapshot_id,
       diverged_at_sim_seconds, diverged_at_event_seq, diverged_at, created_at)
     VALUES (%L, %L, 'branch', %L, %L, 1800, 5, '2026-12-09T11:00Z', '2026-12-09T11:00Z')$q$, :TB, :W, :TG, :SN));
SELECT pg_temp.expect('1 search_path', 'timeline_lineage callable and correct',
  (SELECT string_agg(depth || ':' || coalesce(upto_event_seq::text, '-') || ':' || coalesce(upto_sim_seconds::text, '-'), ' ' ORDER BY depth)
     FROM luxgame.timeline_lineage(:TB)), '0:-:- 1:5:1800.000');
SELECT pg_temp.must_pass('1 search_path', 'timeline_integrity view readable', 'SELECT count(*) FROM luxgame.timeline_integrity');
SELECT pg_temp.must_pass('1 search_path', 'apply_retention runs', 'SELECT luxgame.apply_retention(now())');
SELECT pg_temp.expect('1 search_path', 'decoy tables untouched', (SELECT count(*)::text FROM evil.snapshots), '0');

-- =============================================================================================
-- 2. Item ledger rules cannot be passed with NULL
-- =============================================================================================
SELECT pg_temp.must_fail('2 ledger NULLs', 'gathered with from_kind NULL', format($q$SELECT pg_temp.item(100, %L, 100, 10, 'gathered', 'logs', 1, NULL, 'tree_1', 'robot', 'luxbot')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'gathered with no source id', format($q$SELECT pg_temp.item(101, %L, 101, 10, 'gathered', 'logs', 1, 'world', NULL, 'robot', 'luxbot')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'gathered with no destination id', format($q$SELECT pg_temp.item(102, %L, 102, 10, 'gathered', 'logs', 1, 'world', 'tree_1', 'robot', NULL)$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'manufactured with to_kind NULL', format($q$SELECT pg_temp.item(103, %L, 103, 10, 'manufactured', 'plank', 1, NULL, NULL, NULL, 'luxbot')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'consumed with from_kind NULL', format($q$SELECT pg_temp.item(104, %L, 104, 10, 'consumed', 'logs', 1, NULL, 'luxbot', NULL, NULL, 'crafting')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'consumed with no source id', format($q$SELECT pg_temp.item(105, %L, 105, 10, 'consumed', 'logs', 1, 'robot', NULL, NULL, NULL, 'crafting')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'consumed with no purpose', format($q$SELECT pg_temp.item(106, %L, 106, 10, 'consumed', 'logs', 1, 'robot', 'luxbot', NULL, NULL, NULL)$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'transferred with to_kind NULL', format($q$SELECT pg_temp.item(107, %L, 107, 10, 'transferred', 'logs', 1, 'robot', 'luxbot', NULL, 'box_1')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'transferred with no destination id', format($q$SELECT pg_temp.item(108, %L, 108, 10, 'transferred', 'logs', 1, 'robot', 'luxbot', 'container', NULL)$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'dropped with no pile id', format($q$SELECT pg_temp.item(109, %L, 109, 10, 'dropped', 'logs', 1, 'robot', 'luxbot', 'pile', NULL)$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'collected with from_kind NULL', format($q$SELECT pg_temp.item(110, %L, 110, 10, 'collected', 'logs', 1, NULL, 'pile_1', 'robot', 'luxbot')$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'initial with no holder id', format($q$SELECT pg_temp.item(111, %L, 111, 0, 'initial', 'logs', 1, NULL, NULL, 'robot', NULL)$q$, :TR));
SELECT pg_temp.must_fail('2 ledger NULLs', 'transfer posing as production', format($q$SELECT pg_temp.item(112, %L, 112, 10, 'gathered', 'logs', 1, 'container', 'box_1', 'robot', 'luxbot')$q$, :TR));
SELECT pg_temp.must_pass('2 ledger NULLs', 'valid transferred', format($q$SELECT pg_temp.item(113, %L, 113, 10, 'transferred', 'logs', 1, 'robot', 'luxbot', 'container', 'box_1')$q$, :TR));
SELECT pg_temp.must_pass('2 ledger NULLs', 'valid dropped', format($q$SELECT pg_temp.item(114, %L, 114, 10, 'dropped', 'logs', 1, 'robot', 'luxbot', 'pile', 'pile_1')$q$, :TR));
SELECT pg_temp.must_pass('2 ledger NULLs', 'valid collected', format($q$SELECT pg_temp.item(115, %L, 115, 10, 'collected', 'logs', 1, 'pile', 'pile_1', 'container', 'box_1')$q$, :TR));
SELECT pg_temp.must_pass('2 ledger NULLs', 'valid manufactured', format($q$SELECT pg_temp.item(116, %L, 116, 10, 'manufactured', 'plank', 1, NULL, NULL, 'robot', 'luxbot')$q$, :TR));

-- =============================================================================================
-- 3. Initial inventory counts towards ownership and peak
-- =============================================================================================
SELECT pg_temp.must_fail('3 initial inventory', 'a branch cannot record initial items',
  format($q$SELECT pg_temp.item(200, %L, 1, 0, 'initial', 'logs', 5, NULL, NULL, 'robot', 'luxbot')$q$, :TB));
SELECT pg_temp.must_fail('3 initial inventory', 'initial items only at sim time 0',
  format($q$SELECT pg_temp.item(201, %L, 200, 50, 'initial', 'logs', 5, NULL, NULL, 'robot', 'luxbot')$q$, :TR));
SELECT pg_temp.must_pass('3 initial inventory', 'branch gathers 2 logs (its seq 1)',
  format($q$SELECT pg_temp.item(202, %L, 1, 1900, 'gathered', 'logs', 2, 'world', 'tree_3', 'robot', 'luxbot',
           occ => '2026-12-09T11:05Z')$q$, :TB));

-- The rebuilder's ownership calculation: lineage events in order (ancestors first, inherited up to
-- the branch seq), running sum of initial + production - consumption.
CREATE FUNCTION pg_temp.owned(tl uuid, it text) RETURNS TABLE (initial bigint, owned bigint, peak bigint) LANGUAGE sql AS $$
  WITH ev AS (
    SELECT l.depth, e.seq, e.category, e.quantity
      FROM luxgame.timeline_lineage(tl) l
      JOIN luxgame.item_events e ON e.timeline_id = l.timeline_id AND (l.upto_event_seq IS NULL OR e.seq <= l.upto_event_seq)
     WHERE e.item = it),
  run AS (
    SELECT depth, seq, sum(CASE category WHEN 'consumption' THEN -quantity WHEN 'transfer' THEN 0 ELSE quantity END)
             OVER (ORDER BY depth DESC, seq) AS running
      FROM ev)
  SELECT coalesce((SELECT running FROM run WHERE depth > 0 ORDER BY depth, seq DESC LIMIT 1),
                  (SELECT sum(quantity) FROM ev WHERE category = 'initial'), 0)::bigint,
         (SELECT running FROM run ORDER BY depth, seq DESC LIMIT 1)::bigint,
         (SELECT max(running) FROM run WHERE depth = 0)::bigint
$$;
SELECT pg_temp.expect('3 initial inventory', 'genesis: initial 10, +4, -12, +1 -> owned 3, peak 14',
  (SELECT initial || '/' || owned || '/' || peak FROM pg_temp.owned(:TG, 'logs')), '10/3/14');
SELECT pg_temp.expect('3 initial inventory', 'without initial inventory the same events would give owned -7',
  (SELECT sum(CASE category WHEN 'consumption' THEN -quantity WHEN 'production' THEN quantity ELSE 0 END)::text
     FROM luxgame.item_events WHERE timeline_id = :TG AND item = 'logs'), '-7');
SELECT pg_temp.expect('3 initial inventory', 'branch: inherits 2 at seq 5 (not the seq 6 log), +2 -> owned 4, peak 4',
  (SELECT initial || '/' || owned || '/' || peak FROM pg_temp.owned(:TB, 'logs')), '2/4/4');
SELECT pg_temp.must_pass('3 initial inventory', 'totals row consistent with initial', format(
  $q$INSERT INTO luxgame.timeline_item_totals VALUES (%L, 'logs', 10, 5, 12, 0, 3, 14, 105)$q$, :TG));
SELECT pg_temp.must_fail('3 initial inventory', 'totals row that ignores initial (owned = produced - consumed)', format(
  $q$INSERT INTO luxgame.timeline_item_totals VALUES (%L, 'logs', 2, 2, 0, 0, 2, 4, 1900)$q$, :TB));

-- =============================================================================================
-- 4. Timeline engagement is durable without connection rows
-- =============================================================================================
SELECT pg_temp.must_pass('4 engagement', 'connection row on TG', format(
  $q$INSERT INTO luxgame.connections VALUES (%L, %L, %L, %L, %L, %L, '2026-12-09T10:00Z', '2026-12-09T10:30Z', 1000, '0.0.5')$q$,
  pg_temp.u('90', 1), :S1, :W, :TG, :R, pg_temp.u('91', 1)));
SELECT pg_temp.must_pass('4 engagement', 'session hour for S1 on TG', format(
  $q$INSERT INTO luxgame.session_hours VALUES (%L, %L, %L, '2026-12-09T10:00Z', 600, 900, 300)$q$, :S1, :W, :TG));
SELECT pg_temp.must_pass('4 engagement', 'same session, same hour, on the branch TB', format(
  $q$INSERT INTO luxgame.session_hours VALUES (%L, %L, %L, '2026-12-09T10:00Z', 120, 0, 0)$q$, :S1, :W, :TB));
SELECT pg_temp.must_fail('4 engagement', 'session hour pairing a W2 session with a W timeline', format(
  $q$INSERT INTO luxgame.session_hours VALUES (%L, %L, %L, '2026-12-09T10:00Z', 1, 1, 1)$q$, :S3, :W2, :TG));
SELECT pg_temp.must_pass('4 engagement', 'retention 200 days later deletes the connection', format(
  $q$SELECT luxgame.apply_retention(%L)$q$, '2027-06-30T00:00Z'));
SELECT pg_temp.expect('4 engagement', 'connections left', (SELECT count(*)::text FROM luxgame.connections), '0');
SELECT pg_temp.expect('4 engagement', 'TG engagement still available (active/visible_inactive/background)',
  (SELECT sum(active_seconds) || '/' || sum(visible_inactive_seconds) || '/' || sum(background_seconds)
     FROM luxgame.session_hours WHERE timeline_id = :TG), '600/900/300');
SELECT pg_temp.expect('4 engagement', 'TB engagement separate', (SELECT sum(active_seconds)::text FROM luxgame.session_hours WHERE timeline_id = :TB), '120');

-- =============================================================================================
-- 5. Exact event boundary for snapshots and branches; partial-hour metric buckets
-- =============================================================================================
SELECT pg_temp.expect('5 event boundary', 'branch inherits seq 1..5 of TG, not seq 6 (same sim ms)',
  (SELECT string_agg(e.seq::text, ',' ORDER BY e.seq) FROM luxgame.timeline_lineage(:TB) l
     JOIN luxgame.item_events e ON e.timeline_id = l.timeline_id WHERE l.depth = 1 AND e.seq <= l.upto_event_seq), '1,3,5');
SELECT pg_temp.expect('5 event boundary', 'a sim-time filter alone would also take seq 6',
  (SELECT string_agg(e.seq::text, ',' ORDER BY e.seq) FROM luxgame.timeline_lineage(:TB) l
     JOIN luxgame.item_events e ON e.timeline_id = l.timeline_id WHERE l.depth = 1 AND e.sim_seconds <= l.upto_sim_seconds), '1,3,5,6');
SELECT pg_temp.must_fail('5 event boundary', 'branch with the right sim time but the wrong seq', format(
  $q$INSERT INTO luxgame.timelines (id, world_id, origin, parent_timeline_id, origin_snapshot_id,
       diverged_at_sim_seconds, diverged_at_event_seq, diverged_at, created_at)
     VALUES (%L, %L, 'branch', %L, %L, 1800, 6, now(), now())$q$, pg_temp.u('20', 9), :W, :TG, :SN));
SELECT pg_temp.must_fail('5 event boundary', 'branch with no seq', format(
  $q$INSERT INTO luxgame.timelines (id, world_id, origin, parent_timeline_id, origin_snapshot_id,
       diverged_at_sim_seconds, diverged_at, created_at)
     VALUES (%L, %L, 'branch', %L, %L, 1800, now(), now())$q$, pg_temp.u('20', 8), :W, :TG, :SN));
SELECT pg_temp.must_fail('5 event boundary', 'two events with one seq on a timeline',
  format($q$SELECT pg_temp.item(300, %L, 6, 1801, 'gathered', 'logs', 1, 'world', 'tree_9', 'robot', 'luxbot')$q$, :TG));
SELECT pg_temp.must_fail('5 event boundary', 'changing a branch point later', format(
  $q$UPDATE luxgame.timelines SET diverged_at_event_seq = 6 WHERE id = %L$q$, :TB));
SELECT pg_temp.must_pass('5 event boundary', 'metric bucket closed at the snapshot (1700 to 1800)', format(
  $q$INSERT INTO luxgame.timeline_metrics_hourly (timeline_id, api_run_id, hour_start, sim_seconds_from, sim_seconds_to, metric, value)
     VALUES (%L, %L, '2026-12-09T10:00Z', 1700, 1800, 'robot.seconds.working', 60)$q$, :TG, :R));
SELECT pg_temp.must_pass('5 event boundary', 'next bucket 1800 to 1830 (partial hour)', format(
  $q$INSERT INTO luxgame.timeline_metrics_hourly (timeline_id, api_run_id, hour_start, sim_seconds_from, sim_seconds_to, metric, value)
     VALUES (%L, %L, '2026-12-09T10:00Z', 1800, 1830, 'robot.seconds.working', 30)$q$, :TG, :R));
SELECT pg_temp.must_fail('5 event boundary', 'bucket spanning a sim hour (3500 to 3700)', format(
  $q$INSERT INTO luxgame.timeline_metrics_hourly (timeline_id, api_run_id, hour_start, sim_seconds_from, sim_seconds_to, metric, value)
     VALUES (%L, %L, '2026-12-09T10:00Z', 3500, 3700, 'robot.seconds.working', 1)$q$, :TG, :R));
SELECT pg_temp.must_fail('5 event boundary', 'bucket hour_start not on a UTC hour', format(
  $q$INSERT INTO luxgame.timeline_metrics_hourly (timeline_id, api_run_id, hour_start, sim_seconds_from, sim_seconds_to, metric, value)
     VALUES (%L, %L, '2026-12-09 10:00:00+05:30', 3600, 3700, 'robot.seconds.working', 1)$q$, :TG, :R));
SELECT pg_temp.expect('5 event boundary', 'metric inherited by the branch stops exactly at the branch point',
  (SELECT sum(m.value)::text FROM luxgame.timeline_lineage(:TB) l JOIN luxgame.timeline_metrics_hourly m
     ON m.timeline_id = l.timeline_id WHERE l.depth = 1 AND m.sim_seconds_to <= l.upto_sim_seconds), '60');
SELECT pg_temp.expect('5 event boundary', 'sim_hour derived from the bucket start',
  (SELECT string_agg(sim_hour::text, ',' ORDER BY sim_seconds_from) FROM luxgame.timeline_metrics_hourly WHERE timeline_id = :TG), '0,0');
SELECT pg_temp.must_pass('5 event boundary', 'gap on TG losing seq 7..9 (after the branch point)', format(
  $q$INSERT INTO luxgame.recording_gaps (id, api_run_id, world_id, timeline_id, gap_start, gap_end, first_lost_seq, last_lost_seq, reason, counts_exact, recorded_at)
     VALUES (%L, %L, %L, %L, '2026-12-09T10:39Z', '2026-12-09T10:45Z', 7, 9, 'spool_full', true, now())$q$, pg_temp.u('70', 1), :R, :W, :TG));
SELECT pg_temp.expect('5 event boundary', 'TG incomplete, TB still complete (gap began before the snapshot time but after its seq)',
  (SELECT string_agg(status, ',' ORDER BY timeline_id) FROM luxgame.timeline_integrity WHERE timeline_id IN (:TG, :TB)), 'incomplete,complete');
SELECT pg_temp.must_pass('5 event boundary', 'gap on TG losing seq 4', format(
  $q$INSERT INTO luxgame.recording_gaps (id, api_run_id, world_id, timeline_id, gap_start, gap_end, first_lost_seq, last_lost_seq, reason, counts_exact, recorded_at)
     VALUES (%L, %L, %L, %L, '2026-12-09T10:21Z', '2026-12-09T10:22Z', 4, 4, 'spool_full', true, now())$q$, pg_temp.u('70', 2), :R, :W, :TG));
SELECT pg_temp.expect('5 event boundary', 'now the branch is incomplete too',
  (SELECT status || ':' || gap_count FROM luxgame.timeline_integrity WHERE timeline_id = :TB), 'incomplete:1');
SELECT pg_temp.expect('5 event boundary', 'reset root unaffected',
  (SELECT status FROM luxgame.timeline_integrity WHERE timeline_id = :TR), 'complete');

-- =============================================================================================
-- 6. Late (replayed) events mark derived statistics for recalculation
-- =============================================================================================
DELETE FROM luxgame.derived_dirty_timeline_days;      -- as if the rebuilder had caught up
DELETE FROM luxgame.derived_dirty_timeline_sim_hours;
DELETE FROM luxgame.derived_dirty_player_days;
SELECT pg_temp.must_pass('6 late events', 'spool replays an event that happened 3 days ago, sim hour 2',
  format($q$SELECT pg_temp.item(400, %L, 20, 7300, 'gathered', 'stone', 2, 'world', 'rock_1', 'robot', 'luxbot',
           sess => %L, pl => %L, occ => '2026-12-06T08:00Z')$q$, :TR, :S1, :P1));
SELECT pg_temp.expect('6 late events', 'old UTC day marked dirty',
  (SELECT string_agg(day::text, ',') FROM luxgame.derived_dirty_timeline_days WHERE timeline_id = :TR), '2026-12-06');
SELECT pg_temp.expect('6 late events', 'old sim hour marked dirty',
  (SELECT string_agg(sim_hour::text, ',') FROM luxgame.derived_dirty_timeline_sim_hours WHERE timeline_id = :TR), '2');
SELECT pg_temp.item(400, :TR, 20, 7300, 'gathered', 'stone', 2, 'world', 'rock_1', 'robot', 'luxbot', sess => :S1, pl => :P1, occ => '2026-12-06T08:00Z');
SELECT pg_temp.expect('6 late events', 'replaying the same event again marks nothing new and adds no row',
  (SELECT count(*)::text FROM luxgame.item_events WHERE id = pg_temp.u('40', 400)), '1');
SELECT pg_temp.must_pass('6 late events', 'late session-hour update', format(
  $q$UPDATE luxgame.session_hours SET active_seconds = 650 WHERE session_id = %L AND timeline_id = %L$q$, :S1, :TG));
SELECT pg_temp.expect('6 late events', 'engagement update marks the timeline day and the player day',
  (SELECT (SELECT count(*) FROM luxgame.derived_dirty_timeline_days WHERE timeline_id = :TG AND day = '2026-12-09')
       || '/' || (SELECT count(*) FROM luxgame.derived_dirty_player_days WHERE player_id = :P1 AND day = '2026-12-09')), '1/1');
SELECT pg_temp.must_pass('6 late events', 'late login', format(
  $q$INSERT INTO luxgame.logins VALUES (%L, %L, %L, '2026-12-05T07:00Z', 'anonymous', '0.0.5', 'desktop', 'chrome')$q$,
  pg_temp.u('52', 1), :P1, :I1));
SELECT pg_temp.expect('6 late events', 'login marks its player day',
  (SELECT count(*)::text FROM luxgame.derived_dirty_player_days WHERE player_id = :P1 AND day = '2026-12-05'), '1');
-- Rebuilder race: it reads a mark, another late event arrives for the same day, then it deletes
-- only marks it has not seen renewed.
CREATE TEMP TABLE seen AS SELECT timeline_id, day, marked_at FROM luxgame.derived_dirty_timeline_days WHERE timeline_id = :TR;
SELECT pg_temp.must_pass('6 late events', 'another late event for the same day while rebuilding',
  format($q$SELECT pg_temp.item(401, %L, 21, 7310, 'gathered', 'stone', 1, 'world', 'rock_2', 'robot', 'luxbot',
           occ => '2026-12-06T08:05Z')$q$, :TR));
DELETE FROM luxgame.derived_dirty_timeline_days d USING seen s
 WHERE d.timeline_id = s.timeline_id AND d.day = s.day AND d.marked_at <= s.marked_at;
SELECT pg_temp.expect('6 late events', 'renewed mark survives the rebuilder''s delete',
  (SELECT count(*)::text FROM luxgame.derived_dirty_timeline_days WHERE timeline_id = :TR AND day = '2026-12-06'), '1');

-- =============================================================================================
-- 7. Cross-record referential integrity
-- =============================================================================================
SELECT pg_temp.must_fail('7 references', 'login using another player''s identity', format(
  $q$INSERT INTO luxgame.logins VALUES (%L, %L, %L, now(), 'anonymous', '0.0.5', 'desktop', NULL)$q$, pg_temp.u('52', 2), :P1, :I2));
SELECT pg_temp.must_fail('7 references', 'event whose session belongs to another player',
  format($q$SELECT pg_temp.item(500, %L, 500, 10, 'manufactured', 'plank', 1, NULL, NULL, 'robot', 'luxbot', sess => %L, pl => %L)$q$, :TR, :S2, :P1));
SELECT pg_temp.must_fail('7 references', 'event with a session but no player',
  format($q$SELECT pg_temp.item(501, %L, 501, 10, 'manufactured', 'plank', 1, NULL, NULL, 'robot', 'luxbot', sess => %L)$q$, :TR, :S1));
SELECT pg_temp.must_fail('7 references', 'event whose session is in another world',
  format($q$SELECT pg_temp.item(502, %L, 502, 10, 'manufactured', 'plank', 1, NULL, NULL, 'robot', 'luxbot', sess => %L, pl => %L)$q$, :TR, :S3, :P1));
SELECT pg_temp.must_fail('7 references', 'event on a timeline of another world',
  format($q$SELECT pg_temp.item(503, %L, 503, 10, 'manufactured', 'plank', 1, NULL, NULL, 'robot', 'luxbot', wo => %L)$q$, :TR, :W2));
SELECT pg_temp.must_fail('7 references', 'item event on TB pointing at an instruction of TG',
  format($q$SELECT pg_temp.item(504, %L, 504, 1950, 'gathered', 'logs', 1, 'world', 'tree_4', 'robot', 'luxbot', instr => %L)$q$, :TB, :IN1));
SELECT pg_temp.must_fail('7 references', 'world change on TB pointing at an instruction of TG', format(
  $q$INSERT INTO luxgame.world_change_events (id, world_id, timeline_id, api_run_id, occurred_at, sim_seconds, seq, instruction_id, change, object_kind)
     VALUES (%L, %L, %L, %L, now(), 1950, 505, %L, 'placed', 'storage_box')$q$, pg_temp.u('41', 1), :W, :TB, :R, :IN1));
INSERT INTO luxgame.instructions (id, world_id, timeline_id, api_run_id, occurred_at, sim_seconds, seq, task_id, task_type)
VALUES ('80000000-0000-7000-8000-000000000003', :W, :TG, :R, '2026-12-09T10:41Z', 1810, 30, 'task-2', 'gather');
SELECT pg_temp.must_fail('7 references', 'completion recorded on a different timeline from its (still open) instruction', format(
  $q$INSERT INTO luxgame.instruction_events (id, instruction_id, world_id, timeline_id, api_run_id, occurred_at,
       sim_seconds, seq, worked_seconds, outcome) VALUES (%L, %L, %L, %L, %L, now(), 2000, 506, 5, 'completed')$q$,
  pg_temp.u('81', 3), '80000000-0000-7000-8000-000000000003', :W, :TB, :R));
SELECT pg_temp.must_fail('7 references', 'instruction issued with another player''s session', format(
  $q$INSERT INTO luxgame.instructions (id, world_id, timeline_id, api_run_id, session_id, player_id, occurred_at,
       sim_seconds, seq, task_id, task_type) VALUES (%L, %L, %L, %L, %L, %L, now(), 10, 507, 'task-x', 'gather')$q$,
  pg_temp.u('80', 2), :W, :TR, :R, :S2, :P1));
SELECT pg_temp.must_fail('7 references', 'connection whose session is in another world', format(
  $q$INSERT INTO luxgame.connections VALUES (%L, %L, %L, %L, %L, %L, now(), NULL, NULL, '0.0.5')$q$,
  pg_temp.u('90', 2), :S3, :W, :TG, :R, pg_temp.u('91', 2)));
SELECT pg_temp.must_fail('7 references', 'gap naming a timeline but no world', format(
  $q$INSERT INTO luxgame.recording_gaps (id, api_run_id, timeline_id, gap_start, reason, counts_exact, recorded_at)
     VALUES (%L, %L, %L, now(), 'other', true, now())$q$, pg_temp.u('70', 3), :R, :TG));
SELECT pg_temp.must_pass('7 references', 'valid login with the player''s own identity', format(
  $q$INSERT INTO luxgame.logins VALUES (%L, %L, %L, now(), 'anonymous', '0.0.5', 'desktop', NULL)$q$, pg_temp.u('52', 3), :P2, :I2));

-- =============================================================================================
-- Kept from revision 1: append-only, idempotency, UTC, history index
-- =============================================================================================
SELECT pg_temp.must_fail('9 kept', 'updating an item event', 'UPDATE luxgame.item_events SET quantity = 99');
SELECT pg_temp.must_fail('9 kept', 'updating an instruction', 'UPDATE luxgame.instructions SET task_type = ''x''');
SELECT pg_temp.must_fail('9 kept', 'updating a snapshot', 'UPDATE luxgame.snapshots SET label = ''x''');
SELECT pg_temp.expect('9 kept', 'replayed item event ignored by ON CONFLICT',
  (SELECT count(*)::text FROM luxgame.item_events WHERE timeline_id = :TG), '4');
SELECT pg_temp.must_fail('9 kept', 'session hour that is not a UTC hour', format(
  $q$INSERT INTO luxgame.session_hours VALUES (%L, %L, %L, '2026-12-09 10:00:00+05:30', 1, 1, 1)$q$, :S2, :W, :TG));

RESET ROLE;
\echo
SELECT n, area, label, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, left(detail, 90) AS detail
  FROM pg_temp.results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) AS passed, count(*) FILTER (WHERE NOT ok) AS failed FROM pg_temp.results;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_temp.results WHERE NOT ok) THEN RAISE EXCEPTION 'some tests failed'; END IF;
END $$;
