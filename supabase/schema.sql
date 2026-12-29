-- =====================================================================
-- Undercut – Datenbank-Schema für Supabase
--
-- Einmalig im Supabase-Dashboard ausführen: SQL Editor → New query →
-- diesen Inhalt einfügen → Run. Das Skript ist wiederholbar.
--
-- Grundsätze
--  * Tippschluss prüft die DATENBANK mit ihrer eigenen Uhr (now()).
--  * Gegnertipps sind erst nach Tippschluss lesbar (Row Level Security).
--  * Driver of the Day liegt in einer eigenen Tabelle: tippbar bis
--    30 Min. nach Rennstart, für den Gegner erst danach sichtbar.
--  * Nur freigeschaltete E-Mail-Adressen können ein Konto anlegen.
-- =====================================================================

-- ---------- Spieler ----------

-- Wer mitspielen darf (E-Mail → Spielerplatz). Nach dem Ausführen füllen:
--   insert into public.allowed_players (email, slot) values
--     ('du@example.com', 'p1'), ('freundin@example.com', 'p2');
create table if not exists public.allowed_players (
  email text primary key,
  slot  text not null unique check (slot in ('p1', 'p2'))
);

create table if not exists public.profiles (
  id   uuid primary key references auth.users (id) on delete cascade,
  slot text not null unique check (slot in ('p1', 'p2')),
  name text not null default ''
);

-- Neues Konto: nur erlaubte Adressen, Profil mit Spielerplatz anlegen
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_slot text;
begin
  select slot into v_slot from public.allowed_players where lower(email) = lower(new.email);
  if v_slot is null then
    raise exception 'UNDERCUT_NOT_ALLOWED: Diese E-Mail-Adresse ist nicht freigeschaltet.';
  end if;
  insert into public.profiles (id, slot, name)
  values (new.id, v_slot, coalesce(nullif(split_part(new.email, '@', 1), ''), v_slot))
  on conflict (id) do nothing;
  return new;
end $$;

-- (Prüfung vor dem Anlegen, Profil nach dem Anlegen – Fremdschlüssel braucht den Nutzer)
create or replace function public.handle_new_user_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.allowed_players where lower(email) = lower(new.email)) then
    raise exception 'UNDERCUT_NOT_ALLOWED: Diese E-Mail-Adresse ist nicht freigeschaltet.';
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  before insert on auth.users
  for each row execute function public.handle_new_user_check();

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Spielerplatz des angemeldeten Nutzers
create or replace function public.my_slot()
returns text language sql stable security definer set search_path = public as $$
  select slot from public.profiles where id = auth.uid()
$$;

-- ---------- Stammdaten ----------

-- Rennen mit Sessions als JSON: [{ "id", "type", "start" }]
create table if not exists public.races (
  id       text primary key,              -- "2027-1", Testrennen "2027-900"
  season   int  not null,
  round    int  not null,
  name     text not null,
  circuit  text not null default '',
  locality text not null default '',
  country  text not null default '',
  sessions jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists races_season on public.races (season);

create table if not exists public.drivers (
  pk     text primary key,                -- "2027:max_verstappen"
  season int  not null,
  data   jsonb not null
);
create index if not exists drivers_season on public.drivers (season);

create table if not exists public.teams (
  pk     text primary key,                -- "2027:ferrari"
  season int  not null,
  data   jsonb not null
);
create index if not exists teams_season on public.teams (season);

-- Gemeinsame Einstellungen, z. B. manuell ein-/ausgeblendete Fahrer
create table if not exists public.meta (
  key   text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Startzeit einer Session (NULL, wenn unbekannt)
create or replace function public.session_start(p_session_id text)
returns timestamptz language sql stable security definer set search_path = public as $$
  select (s ->> 'start')::timestamptz
  from public.races r, jsonb_array_elements(r.sessions) s
  where s ->> 'id' = p_session_id
  limit 1
$$;

create or replace function public.session_type(p_session_id text)
returns text language sql stable security definer set search_path = public as $$
  select s ->> 'type'
  from public.races r, jsonb_array_elements(r.sessions) s
  where s ->> 'id' = p_session_id
  limit 1
$$;

-- Erste Session einer Saison (ohne Testrennen) = Tippschluss Saisontipps
create or replace function public.season_start(p_season int)
returns timestamptz language sql stable security definer set search_path = public as $$
  select min((s ->> 'start')::timestamptz)
  from public.races r, jsonb_array_elements(r.sessions) s
  where r.season = p_season and r.round < 900
$$;

-- Schutz: Eine bereits begonnene Session darf nicht verschoben oder gelöscht
-- werden (sonst ließe sich der Tippschluss aushebeln).
create or replace function public.protect_started_sessions()
returns trigger language plpgsql as $$
declare
  old_s jsonb;
  new_start timestamptz;
begin
  for old_s in select * from jsonb_array_elements(old.sessions) loop
    if (old_s ->> 'start')::timestamptz <= now() then
      if tg_op = 'DELETE' then
        if old.round < 900 then
          raise exception 'UNDERCUT_LOCKED: Rennen mit begonnenen Sessions können nicht gelöscht werden.';
        end if;
      else
        select (s ->> 'start')::timestamptz into new_start
        from jsonb_array_elements(new.sessions) s where s ->> 'id' = old_s ->> 'id';
        if new_start is distinct from (old_s ->> 'start')::timestamptz then
          raise exception 'UNDERCUT_LOCKED: Begonnene Sessions können nicht verschoben werden.';
        end if;
      end if;
    end if;
  end loop;
  return coalesce(new, old);
end $$;

drop trigger if exists races_protect on public.races;
create trigger races_protect
  before update or delete on public.races
  for each row execute function public.protect_started_sessions();

-- ---------- Tipps ----------

-- Platzierungen + schnellste Runde + SC/VSC. Sperre: Sessionbeginn.
create table if not exists public.tips (
  id         text primary key,            -- "<sessionId>:<slot>"
  session_id text not null,
  player     text not null check (player in ('p1', 'p2')),
  data       jsonb not null,              -- { order: [...], bonus: { fastestLap, safetyCar } }
  updated_at timestamptz not null default now(),
  unique (session_id, player)
);

-- Driver of the Day. Sperre: Rennstart + 30 Minuten.
create table if not exists public.dotd_tips (
  id         text primary key,            -- "<sessionId>:<slot>"
  session_id text not null,
  player     text not null check (player in ('p1', 'p2')),
  driver_id  text,
  updated_at timestamptz not null default now(),
  unique (session_id, player)
);

create or replace function public.check_tip_lock()
returns trigger language plpgsql as $$
declare
  v_start timestamptz := public.session_start(new.session_id);
begin
  if v_start is null then
    raise exception 'UNDERCUT_UNKNOWN_SESSION: Session nicht gefunden.';
  end if;
  if now() >= v_start then
    raise exception 'UNDERCUT_LOCKED: Die Session hat bereits begonnen – Tippen nicht mehr möglich.';
  end if;
  new.id := new.session_id || ':' || new.player;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists tips_lock on public.tips;
create trigger tips_lock before insert or update on public.tips
  for each row execute function public.check_tip_lock();

create or replace function public.check_dotd_lock()
returns trigger language plpgsql as $$
declare
  v_start timestamptz := public.session_start(new.session_id);
begin
  if v_start is null then
    raise exception 'UNDERCUT_UNKNOWN_SESSION: Session nicht gefunden.';
  end if;
  if public.session_type(new.session_id) <> 'race' then
    raise exception 'UNDERCUT_INVALID: Driver of the Day gibt es nur beim Rennen.';
  end if;
  if now() >= v_start + interval '30 minutes' then
    raise exception 'UNDERCUT_LOCKED: Driver of the Day ist gesperrt (30 Min. nach Rennstart).';
  end if;
  new.id := new.session_id || ':' || new.player;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists dotd_lock on public.dotd_tips;
create trigger dotd_lock before insert or update on public.dotd_tips
  for each row execute function public.check_dotd_lock();

-- ---------- Ergebnisse ----------

create table if not exists public.results (
  session_id text primary key,
  data       jsonb not null,              -- { order: [...], bonus: {...} }
  source     text not null default 'manual' check (source in ('api', 'manual')),
  updated_at timestamptz not null default now()
);

-- Ergebnisse erst nach Sessionbeginn
create or replace function public.check_result_time()
returns trigger language plpgsql as $$
declare
  v_start timestamptz := public.session_start(new.session_id);
begin
  if v_start is null or now() < v_start then
    raise exception 'UNDERCUT_TOO_EARLY: Ergebnisse erst nach Sessionbeginn.';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists results_time on public.results;
create trigger results_time before insert or update on public.results
  for each row execute function public.check_result_time();

-- ---------- Saison ----------

create table if not exists public.season_tips (
  id      text primary key,               -- "<season>:<slot>"
  season  int  not null,
  player  text not null check (player in ('p1', 'p2')),
  data    jsonb not null,                 -- { championDriverId, championTeamId }
  updated_at timestamptz not null default now(),
  unique (season, player)
);

create or replace function public.check_season_tip_lock()
returns trigger language plpgsql as $$
declare
  v_start timestamptz := public.season_start(new.season);
begin
  if v_start is not null and now() >= v_start then
    raise exception 'UNDERCUT_LOCKED: Die Saison hat begonnen – Saisontipps sind gesperrt.';
  end if;
  new.id := new.season || ':' || new.player;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists season_tips_lock on public.season_tips;
create trigger season_tips_lock before insert or update on public.season_tips
  for each row execute function public.check_season_tip_lock();

create table if not exists public.season_results (
  season int primary key,
  data   jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------- Boxenfunk ----------

create table if not exists public.messages (
  id          bigint generated always as identity primary key,
  from_player text not null check (from_player in ('p1', 'p2')),
  to_player   text not null check (to_player in ('p1', 'p2')),
  text        text not null check (char_length(text) between 1 and 280),
  sent_at     timestamptz not null default now(),
  read_at     timestamptz
);

-- Empfänger darf nur read_at setzen
create or replace function public.protect_message_update()
returns trigger language plpgsql as $$
begin
  if new.from_player <> old.from_player or new.to_player <> old.to_player
     or new.text <> old.text or new.sent_at <> old.sent_at then
    raise exception 'UNDERCUT_INVALID: Nachrichten können nicht geändert werden.';
  end if;
  return new;
end $$;

drop trigger if exists messages_protect on public.messages;
create trigger messages_protect before update on public.messages
  for each row execute function public.protect_message_update();


-- =====================================================================
-- Row Level Security
-- =====================================================================

alter table public.allowed_players enable row level security;
alter table public.profiles       enable row level security;
alter table public.races          enable row level security;
alter table public.drivers        enable row level security;
alter table public.teams          enable row level security;
alter table public.meta           enable row level security;
alter table public.tips           enable row level security;
alter table public.dotd_tips      enable row level security;
alter table public.results        enable row level security;
alter table public.season_tips    enable row level security;
alter table public.season_results enable row level security;
alter table public.messages       enable row level security;

-- Hilfsfunktion: angemeldet und freigeschaltet
create or replace function public.is_player()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid())
$$;

-- Wer hat schon getippt? Nur ja/nein – ohne Inhalt (auch vor Tippschluss)
create or replace function public.tip_status()
returns table (session_id text, player text)
language sql stable security definer set search_path = public as $$
  select t.session_id, t.player from public.tips t
  where public.is_player() and coalesce(jsonb_array_length(t.data -> 'order'), 0) > 0
    and exists (select 1 from jsonb_array_elements_text(t.data -> 'order') e where e <> '')
$$;
revoke all on function public.tip_status() from public, anon;
grant execute on function public.tip_status() to authenticated;

drop policy if exists profiles_read  on public.profiles;
drop policy if exists profiles_write on public.profiles;
create policy profiles_read  on public.profiles for select to authenticated using (public.is_player());
create policy profiles_write on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid() and slot = public.my_slot());

-- Stammdaten: alle Spieler lesen und schreiben (Kalender-Sync, Testrennen)
drop policy if exists races_all on public.races;
create policy races_all on public.races for all to authenticated
  using (public.is_player()) with check (public.is_player());
drop policy if exists drivers_all on public.drivers;
create policy drivers_all on public.drivers for all to authenticated
  using (public.is_player()) with check (public.is_player());
drop policy if exists teams_all on public.teams;
create policy teams_all on public.teams for all to authenticated
  using (public.is_player()) with check (public.is_player());
drop policy if exists meta_all on public.meta;
create policy meta_all on public.meta for all to authenticated
  using (public.is_player()) with check (public.is_player());

-- Tipps: eigene immer; fremde erst nach Sessionbeginn
drop policy if exists tips_read   on public.tips;
drop policy if exists tips_insert on public.tips;
drop policy if exists tips_update on public.tips;
create policy tips_read on public.tips for select to authenticated using (
  public.is_player() and (player = public.my_slot() or now() >= public.session_start(session_id))
);
create policy tips_insert on public.tips for insert to authenticated with check (player = public.my_slot());
create policy tips_update on public.tips for update to authenticated
  using (player = public.my_slot()) with check (player = public.my_slot());

-- Driver of the Day: fremde erst 30 Min. nach Rennstart
drop policy if exists dotd_read   on public.dotd_tips;
drop policy if exists dotd_insert on public.dotd_tips;
drop policy if exists dotd_update on public.dotd_tips;
create policy dotd_read on public.dotd_tips for select to authenticated using (
  public.is_player() and (player = public.my_slot()
    or now() >= public.session_start(session_id) + interval '30 minutes')
);
create policy dotd_insert on public.dotd_tips for insert to authenticated with check (player = public.my_slot());
create policy dotd_update on public.dotd_tips for update to authenticated
  using (player = public.my_slot()) with check (player = public.my_slot());

-- Ergebnisse: alle Spieler
drop policy if exists results_all on public.results;
create policy results_all on public.results for all to authenticated
  using (public.is_player()) with check (public.is_player());

-- Saisontipps: eigene immer; fremde nach Saisonstart
drop policy if exists season_tips_read   on public.season_tips;
drop policy if exists season_tips_insert on public.season_tips;
drop policy if exists season_tips_update on public.season_tips;
create policy season_tips_read on public.season_tips for select to authenticated using (
  public.is_player() and (player = public.my_slot()
    or (public.season_start(season) is not null and now() >= public.season_start(season)))
);
create policy season_tips_insert on public.season_tips for insert to authenticated with check (player = public.my_slot());
create policy season_tips_update on public.season_tips for update to authenticated
  using (player = public.my_slot()) with check (player = public.my_slot());

drop policy if exists season_results_all on public.season_results;
create policy season_results_all on public.season_results for all to authenticated
  using (public.is_player()) with check (public.is_player());

-- Boxenfunk: nur eigene Unterhaltung; senden nur als man selbst
drop policy if exists messages_read   on public.messages;
drop policy if exists messages_insert on public.messages;
drop policy if exists messages_update on public.messages;
create policy messages_read on public.messages for select to authenticated using (
  public.my_slot() in (from_player, to_player)
);
create policy messages_insert on public.messages for insert to authenticated with check (
  from_player = public.my_slot() and to_player <> from_player
);
create policy messages_update on public.messages for update to authenticated
  using (to_player = public.my_slot()) with check (to_player = public.my_slot());

-- =====================================================================
-- Zugriffsrechte für die App (angemeldete Spieler). Nicht angemeldete
-- Besucher (anon) bekommen keine Rechte. Welche Zeilen sichtbar sind,
-- regeln zusätzlich die Policies oben (Row Level Security).
-- =====================================================================
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.profiles, public.races, public.drivers, public.teams, public.meta,
  public.tips, public.dotd_tips, public.results, public.season_tips,
  public.season_results, public.messages
  to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function
  public.my_slot(), public.is_player(), public.session_start(text), public.session_type(text),
  public.season_start(int), public.tip_status()
  to authenticated;
revoke all on public.allowed_players from anon, authenticated;

-- =====================================================================
-- Echtzeit: Änderungen live an die Apps senden
-- =====================================================================
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['profiles','races','drivers','teams','meta','tips','dotd_tips',
                             'results','season_tips','season_results','messages'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
