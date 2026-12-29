-- =====================================================================
-- Sicherheitstests für das Undercut-Schema (lokal gegen PostgreSQL).
-- Jeder Test meldet OK oder bricht mit einer Fehlermeldung ab.
-- =====================================================================
\set ON_ERROR_STOP 1
set client_min_messages = warning;

-- Hilfen ---------------------------------------------------------------
create or replace function pg_temp.login(p_email text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', (select id::text from auth.users where email = p_email), false);
  execute 'set role authenticated';
end $$;

create or replace function pg_temp.expect_error(p_sql text, p_like text, p_name text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm like p_like then
      raise notice 'OK   %', p_name;
      return;
    end if;
    raise exception 'FAIL % – falscher Fehler: %', p_name, sqlerrm;
  end;
  raise exception 'FAIL % – kein Fehler, obwohl erwartet', p_name;
end $$;

create or replace function pg_temp.expect(p_ok boolean, p_name text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL %', p_name; end if;
  raise notice 'OK   %', p_name;
end $$;

set client_min_messages = notice;

-- Daten ----------------------------------------------------------------
insert into public.allowed_players (email, slot) values ('a@test.de', 'p1'), ('b@test.de', 'p2');
insert into auth.users (email) values ('a@test.de'), ('b@test.de');
select pg_temp.expect_error($$insert into auth.users (email) values ('fremd@test.de')$$, '%UNDERCUT_NOT_ALLOWED%', 'Fremde E-Mail kann kein Konto anlegen');
select pg_temp.expect((select string_agg(slot, ',' order by slot) from public.profiles) = 'p1,p2', 'Profile mit Spielerplatz angelegt');

-- Rennen: R1 normal, R900 Testrennen
insert into public.races (id, season, round, name, sessions) values
 ('2027-1', 2027, 1, 'GP', jsonb_build_array(
    jsonb_build_object('id', '2027-1-quali', 'type', 'quali', 'start', now() - interval '10 minutes'),
    jsonb_build_object('id', '2027-1-race',  'type', 'race',  'start', now() - interval '10 minutes'),
    jsonb_build_object('id', '2027-1-sprint','type', 'sprint','start', now() + interval '1 hour'))),
 ('2027-2', 2027, 2, 'GP2', jsonb_build_array(
    jsonb_build_object('id', '2027-2-race',  'type', 'race',  'start', now() - interval '40 minutes'))),
 ('2027-900', 2027, 900, 'Test', jsonb_build_array(
    jsonb_build_object('id', '2027-900-race','type', 'race',  'start', now() - interval '5 minutes')));

-- Testdaten "aus der Vergangenheit" ohne Trigger anlegen
set session_replication_role = replica;
insert into public.tips (id, session_id, player, data) values
 ('2027-1-quali:p1', '2027-1-quali', 'p1', '{"order":["ver"]}'),
 ('2027-1-sprint:p1', '2027-1-sprint', 'p1', '{"order":["nor"]}');
insert into public.dotd_tips (id, session_id, player, driver_id) values
 ('2027-1-race:p1', '2027-1-race', 'p1', 'ham'),
 ('2027-2-race:p1', '2027-2-race', 'p1', 'lec');
set session_replication_role = origin;

-- Tippschluss ------------------------------------------------------------
select pg_temp.login('a@test.de');
insert into public.tips (session_id, player, data) values ('2027-1-sprint', 'p1', '{"order":["pia"]}')
  on conflict (session_id, player) do update set data = excluded.data;
select pg_temp.expect((select data->'order'->>0 from public.tips where id = '2027-1-sprint:p1') = 'pia', 'Tipp vor Sessionbeginn wird angenommen');
select pg_temp.expect_error($$insert into public.tips (session_id, player, data) values ('2027-1-quali', 'p1', '{"order":["x"]}') on conflict (session_id, player) do update set data = excluded.data$$, '%UNDERCUT_LOCKED%', 'Tipp nach Sessionbeginn wird abgelehnt');
select pg_temp.expect_error($$update public.tips set data = '{"order":["x"]}' where id = '2027-1-quali:p1'$$, '%UNDERCUT_LOCKED%', 'Nachträgliches Ändern eines Tipps wird abgelehnt');
select pg_temp.expect_error($$insert into public.tips (session_id, player, data) values ('2027-1-sprint', 'p2', '{"order":["x"]}')$$, '%row-level security%', 'Tippen im Namen des Gegners wird abgelehnt');
select pg_temp.expect_error($$insert into public.tips (session_id, player, data) values ('gibts-nicht', 'p1', '{}')$$, '%UNDERCUT_UNKNOWN_SESSION%', 'Tipp für unbekannte Session wird abgelehnt');

-- Sichtbarkeit -------------------------------------------------------------
reset role;
select pg_temp.login('b@test.de');
select pg_temp.expect((select count(*) from public.tips where id = '2027-1-sprint:p1') = 0, 'Gegnertipp vor Sessionbeginn unsichtbar');
select pg_temp.expect((select count(*) from public.tips where id = '2027-1-quali:p1') = 1, 'Gegnertipp nach Sessionbeginn sichtbar');

select pg_temp.expect((select count(*) from public.tip_status() where session_id = '2027-1-sprint' and player = 'p1') = 1, 'Tippstatus des Gegners (ohne Inhalt) vor Sessionbeginn sichtbar');

-- Driver of the Day ----------------------------------------------------------
select pg_temp.expect((select count(*) from public.dotd_tips where id = '2027-1-race:p1') = 0, 'Gegner-DotD 10 Min. nach Start noch verdeckt');
select pg_temp.expect((select count(*) from public.dotd_tips where id = '2027-2-race:p1') = 1, 'Gegner-DotD 40 Min. nach Start sichtbar');
insert into public.dotd_tips (session_id, player, driver_id) values ('2027-1-race', 'p2', 'rus')
  on conflict (session_id, player) do update set driver_id = excluded.driver_id;
select pg_temp.expect((select driver_id from public.dotd_tips where id = '2027-1-race:p2') = 'rus', 'DotD 10 Min. nach Rennstart wird angenommen');
select pg_temp.expect_error($$insert into public.dotd_tips (session_id, player, driver_id) values ('2027-2-race', 'p2', 'x')$$, '%UNDERCUT_LOCKED%', 'DotD 40 Min. nach Rennstart wird abgelehnt');
select pg_temp.expect_error($$insert into public.dotd_tips (session_id, player, driver_id) values ('2027-1-quali', 'p2', 'x')$$, '%UNDERCUT_INVALID%', 'DotD nur beim Rennen');
select pg_temp.expect_error($$insert into public.tips (session_id, player, data) values ('2027-1-race', 'p2', '{"order":[],"bonus":{"fastestLap":"x"}}')$$, '%UNDERCUT_LOCKED%', 'Schnellste Runde nach Rennstart gesperrt');

-- Kalender-Schutz -----------------------------------------------------------
select pg_temp.expect_error($$update public.races set sessions = jsonb_set(sessions, '{0,start}', to_jsonb(now() + interval '1 day')) where id = '2027-1'$$, '%UNDERCUT_LOCKED%', 'Begonnene Session kann nicht verschoben werden');
update public.races set sessions = jsonb_set(sessions, '{2,start}', to_jsonb(now() + interval '2 hours')) where id = '2027-1';
select pg_temp.expect((select count(*) from public.races where id = '2027-1') = 1, 'Künftige Session darf verschoben werden');
select pg_temp.expect_error($$delete from public.races where id = '2027-1'$$, '%UNDERCUT_LOCKED%', 'Echtes Rennen mit begonnenen Sessions nicht löschbar');
delete from public.races where id = '2027-900';
select pg_temp.expect((select count(*) from public.races where id = '2027-900') = 0, 'Testrennen ist löschbar');

-- Ergebnisse ----------------------------------------------------------------
insert into public.results (session_id, data) values ('2027-1-quali', '{"order":["ver"]}');
select pg_temp.expect((select count(*) from public.results) = 1, 'Ergebnis nach Sessionbeginn speicherbar');
select pg_temp.expect_error($$insert into public.results (session_id, data) values ('2027-1-sprint', '{}')$$, '%UNDERCUT_TOO_EARLY%', 'Ergebnis vor Sessionbeginn abgelehnt');

-- Saisontipps ----------------------------------------------------------------
select pg_temp.expect_error($$insert into public.season_tips (season, player, data) values (2027, 'p2', '{}')$$, '%UNDERCUT_LOCKED%', 'Saisontipp nach Saisonstart gesperrt');
insert into public.season_tips (season, player, data) values (2028, 'p2', '{"championDriverId":"ver"}');
select pg_temp.expect((select count(*) from public.season_tips where season = 2028) = 1, 'Saisontipp vor Saisonstart möglich');
reset role;
select pg_temp.login('a@test.de');
select pg_temp.expect((select count(*) from public.season_tips where season = 2028) = 0, 'Gegner-Saisontipp vor Saisonstart unsichtbar');

-- Boxenfunk ------------------------------------------------------------------
insert into public.messages (from_player, to_player, text) values ('p1', 'p2', 'Box box');
select pg_temp.expect_error($$insert into public.messages (from_player, to_player, text) values ('p2', 'p1', 'gefälscht')$$, '%row-level security%', 'Nachricht im Namen des Gegners abgelehnt');
update public.messages set read_at = now() where from_player = 'p1';
select pg_temp.expect((select read_at from public.messages limit 1) is null, 'Absender kann eigene Nachricht nicht als gelesen markieren');
reset role;
select pg_temp.login('b@test.de');
update public.messages set read_at = now() where to_player = 'p2';
select pg_temp.expect((select read_at from public.messages limit 1) is not null, 'Empfänger markiert als gelesen');
select pg_temp.expect_error($$update public.messages set text = 'geändert' where to_player = 'p2'$$, '%UNDERCUT_INVALID%', 'Nachrichtentext nicht änderbar');

-- Profile --------------------------------------------------------------------
update public.profiles set name = 'Bea' where id = auth.uid();
select pg_temp.expect((select name from public.profiles where slot = 'p2') = 'Bea', 'Eigenen Namen ändern');
update public.profiles set name = 'Hack' where slot = 'p1';
select pg_temp.expect((select name from public.profiles where slot = 'p1') <> 'Hack', 'Gegnernamen ändern nicht möglich');
select pg_temp.expect_error($$update public.profiles set slot = 'p1' where id = auth.uid()$$, '%', 'Spielerplatz nicht änderbar');

-- Nicht angemeldet -------------------------------------------------------------
reset role;
set role anon;
select pg_temp.expect_error($$select count(*) from public.tips$$, '%permission denied%', 'Ohne Login kein Zugriff auf Tipps');
select pg_temp.expect_error($$select count(*) from public.races$$, '%permission denied%', 'Ohne Login kein Zugriff auf Rennen');
select pg_temp.expect_error($$select * from public.tip_status()$$, '%permission denied%', 'Tippstatus ohne Login nicht abrufbar');

reset role;
\echo 'ALLE TESTS BESTANDEN'
