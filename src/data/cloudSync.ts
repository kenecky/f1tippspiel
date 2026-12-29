import type { RealtimeChannel } from '@supabase/supabase-js';
import type { Driver, Player, PlayerId, Team } from '../domain/types';
import {
  mergeTip, mergeTips, messageFromRow, raceFromRow, resultFromRow, seasonResultFromRow, seasonTipFromRow, tipId,
  type DotdRow, type KeyedRow, type MessageRow, type ProfileRow, type RaceRow, type ResultRow,
  type SeasonResultRow, type SeasonTipRow, type TipRow,
} from './cloudMapping';
import { db } from './db';
import { supabase } from './supabase';

/**
 * Server → lokaler Speicher.
 * Die Oberfläche liest weiterhin aus IndexedDB (live-aktualisierend). Diese Datei
 * hält den lokalen Speicher aktuell: kompletter Abgleich beim Start, Live-Updates
 * per Realtime und gezieltes Nachladen, wenn durch Zeitablauf Tipps sichtbar werden.
 */

async function all<T>(table: string): Promise<T[]> {
  const { data, error } = await supabase().from(table).select('*');
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

const playersFromProfiles = (rows: ProfileRow[]): Player[] =>
  (['p1', 'p2'] as const).map((slot) => ({ id: slot, name: rows.find((r) => r.slot === slot)?.name || (slot === 'p1' ? 'Spieler 1' : 'Spieler 2') }));

/** Tippstatus (wer hat getippt, ohne Inhalt) vom Server holen */
export async function pullTipStatus() {
  const { data, error } = await supabase().rpc('tip_status');
  if (error) return;
  const ids = ((data ?? []) as { session_id: string; player: string }[]).map((r) => `${r.session_id}:${r.player}`);
  await db.meta.put({ key: 'tipStatus', value: ids });
}

/** Tipps neu laden (z. B. wenn eine Session beginnt und Gegnertipps sichtbar werden) */
export async function pullTips() {
  const [tips, dotds] = await Promise.all([all<TipRow>('tips'), all<DotdRow>('dotd_tips')]);
  const merged = mergeTips(tips, dotds);
  await db.transaction('rw', db.tips, async () => {
    await db.tips.clear();
    await db.tips.bulkPut(merged);
  });
}

export async function pullSeasonTips() {
  const rows = await all<SeasonTipRow>('season_tips');
  await db.transaction('rw', db.seasonTips, async () => {
    await db.seasonTips.clear();
    await db.seasonTips.bulkPut(rows.map(seasonTipFromRow));
  });
}

/** Kompletter Abgleich: Serverstand ersetzt den lokalen Stand */
export async function pullAll(): Promise<void> {
  const [profiles, races, drivers, teams, meta, results, seasonResults, messages] = await Promise.all([
    all<ProfileRow>('profiles'),
    all<RaceRow>('races'),
    all<KeyedRow<Driver>>('drivers'),
    all<KeyedRow<Team>>('teams'),
    all<{ key: string; value: unknown }>('meta'),
    all<ResultRow>('results'),
    all<SeasonResultRow>('season_results'),
    all<MessageRow>('messages'),
  ]);
  await db.transaction('rw', [db.meta, db.races, db.drivers, db.teams, db.results, db.seasonResults, db.messages], async () => {
    await db.meta.put({ key: 'players', value: playersFromProfiles(profiles) });
    for (const m of meta) await db.meta.put({ key: m.key, value: m.value });
    await db.races.clear();
    await db.races.bulkPut(races.map(raceFromRow));
    if (drivers.length) {
      await db.drivers.clear();
      await db.drivers.bulkPut(drivers.map((d) => ({ ...d.data, pk: d.pk })));
    }
    if (teams.length) {
      await db.teams.clear();
      await db.teams.bulkPut(teams.map((t) => ({ ...t.data, pk: t.pk })));
    }
    await db.results.clear();
    await db.results.bulkPut(results.map(resultFromRow));
    await db.seasonResults.clear();
    await db.seasonResults.bulkPut(seasonResults.map(seasonResultFromRow));
    await db.messages.clear();
    await db.messages.bulkPut(messages.map(messageFromRow));
  });
  await Promise.all([pullTips(), pullSeasonTips(), pullTipStatus()]);
  await db.meta.put({ key: 'cloudSyncedAt', value: new Date().toISOString() });
}

/** Eigenes Profil laden und Spielerplatz merken */
export async function loadMe(): Promise<PlayerId | null> {
  const { data: auth } = await supabase().auth.getUser();
  if (!auth.user) return null;
  const { data, error } = await supabase().from('profiles').select('*').eq('id', auth.user.id).maybeSingle<ProfileRow>();
  if (error || !data) return null;
  await db.meta.put({ key: 'me', value: data.slot });
  return data.slot;
}

// ---------- Live-Updates ----------

type Change<T> = { eventType: 'INSERT' | 'UPDATE' | 'DELETE'; new: T; old: Partial<T> };

async function applyTipChange(sessionId: string, player: PlayerId) {
  // Tipp und DotD sind getrennte Tabellen → beide frisch holen und zusammenführen
  const sb = supabase();
  const [t, d] = await Promise.all([
    sb.from('tips').select('*').eq('session_id', sessionId).eq('player', player).maybeSingle<TipRow>(),
    sb.from('dotd_tips').select('*').eq('session_id', sessionId).eq('player', player).maybeSingle<DotdRow>(),
  ]);
  if (!t.data && !d.data) return;
  await db.tips.put(mergeTip(sessionId, player, t.data ?? undefined, d.data ?? undefined));
}

/** Realtime-Kanal: Änderungen der anderen Person sofort übernehmen */
export function subscribeRealtime(): () => void {
  const sb = supabase();
  const on = <T>(channel: RealtimeChannel, table: string, handler: (c: Change<T>) => void) =>
    channel.on('postgres_changes' as never, { event: '*', schema: 'public', table } as never, handler as never);

  const channel = sb.channel('undercut');
  on<RaceRow>(channel, 'races', async (c) => {
    if (c.eventType === 'DELETE') await db.races.delete(c.old.id!);
    else await db.races.put(raceFromRow(c.new));
    requestReplan();
  });
  on<KeyedRow<Driver>>(channel, 'drivers', (c) => c.eventType !== 'DELETE' && db.drivers.put({ ...c.new.data, pk: c.new.pk }));
  on<KeyedRow<Team>>(channel, 'teams', (c) => c.eventType !== 'DELETE' && db.teams.put({ ...c.new.data, pk: c.new.pk }));
  on<{ key: string; value: unknown }>(channel, 'meta', (c) => c.eventType !== 'DELETE' && db.meta.put({ key: c.new.key, value: c.new.value }));
  on<TipRow>(channel, 'tips', (c) => c.eventType !== 'DELETE' && applyTipChange(c.new.session_id, c.new.player));
  on<DotdRow>(channel, 'dotd_tips', (c) => c.eventType !== 'DELETE' && applyTipChange(c.new.session_id, c.new.player));
  on<ResultRow>(channel, 'results', (c) => (c.eventType === 'DELETE' ? db.results.delete(c.old.session_id!) : db.results.put(resultFromRow(c.new))));
  on<SeasonTipRow>(channel, 'season_tips', (c) => c.eventType !== 'DELETE' && db.seasonTips.put(seasonTipFromRow(c.new)));
  on<SeasonResultRow>(channel, 'season_results', (c) => c.eventType !== 'DELETE' && db.seasonResults.put(seasonResultFromRow(c.new)));
  on<MessageRow>(channel, 'messages', (c) => c.eventType !== 'DELETE' && db.messages.put(messageFromRow(c.new)));
  on<ProfileRow>(channel, 'profiles', async () => {
    const rows = await all<ProfileRow>('profiles');
    await db.meta.put({ key: 'players', value: playersFromProfiles(rows) });
  });
  channel.subscribe();
  return () => {
    sb.removeChannel(channel);
  };
}

/**
 * Zeitgesteuertes Nachladen: Zum Sessionbeginn (Gegnertipps sichtbar), 30 Min.
 * nach Rennstart (Gegner-DotD sichtbar) und zum Saisonstart.
 */
let replanNow: () => void = () => {};
/** Nach Kalenderänderungen (z. B. neues Testrennen) die Zeitpunkte neu planen */
export const requestReplan = () => replanNow();

export function scheduleVisibilityRefresh(): () => void {
  let timer = 0;
  let stopped = false;
  const plan = async () => {
    if (stopped) return;
    const races = await db.races.toArray();
    const now = Date.now();
    const moments = races
      .flatMap((r) => r.sessions.flatMap((s) => {
        const t = new Date(s.start).getTime();
        return s.type === 'race' ? [t, t + 30 * 60_000] : [t];
      }))
      .filter((t) => t > now)
      .sort((a, b) => a - b);
    const next = moments[0];
    if (next === undefined) return;
    // Höchstens 24 Std. am Stück warten, dann neu planen
    const wait = Math.min(next - now + 1500, 24 * 3600_000);
    timer = window.setTimeout(async () => {
      try {
        await Promise.all([pullTips(), pullSeasonTips()]);
      } catch {
        /* offline – beim nächsten Mal */
      }
      plan();
    }, wait);
  };
  plan();
  replanNow = () => {
    clearTimeout(timer);
    plan();
  };
  // Kalender kann sich ändern (z. B. neues Testrennen) → regelmäßig neu planen
  const replan = window.setInterval(() => {
    clearTimeout(timer);
    plan();
  }, 5 * 60_000);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(replan);
  };
}

export { tipId };
