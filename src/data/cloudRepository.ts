import { TipLockedError } from '../domain/lock';
import type { Driver, Player, PlayerId, Race, SeasonResult, SeasonTip, SessionResult, Team, Tip } from '../domain/types';
import {
  cloudErrorMessage, driverToRow, mergeTip, messageFromRow, raceToRow, teamToRow, tipId, tipToRow,
  type DotdRow, type MessageRow, type TipRow,
} from './cloudMapping';
import { db } from './db';
import { LocalRepository } from './localRepository';
import type { Repository } from './repository';
import { supabase } from './supabase';
import { requestReplan } from './cloudSync';

/** Fehler der Datenbank als passende App-Fehler werfen */
function fail(error: { message?: string }): never {
  const { locked, text } = cloudErrorMessage(error);
  throw locked ? new TipLockedError(text) : new Error(text);
}

/**
 * Online-Modus: Jede Änderung geht zuerst an Supabase (dort werden Tippschluss
 * und Rechte geprüft) und landet erst nach Bestätigung im lokalen Speicher.
 * Gelesen wird weiterhin lokal (siehe cloudSync.ts) – damit bleibt die App offline nutzbar.
 */
export class CloudRepository implements Repository {
  private local = new LocalRepository();
  /** Schreibvorgänge pro Datensatz der Reihe nach ausführen (schnelles Tippen) */
  private queues = new Map<string, Promise<unknown>>();

  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.queues.set(key, next);
    next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    }).catch(() => undefined);
    return next;
  }

  getPlayers(): Promise<Player[]> {
    return this.local.getPlayers();
  }

  /** Nur der eigene Name wird gespeichert (Server erlaubt nichts anderes) */
  async savePlayers(players: Player[]) {
    const me = (await db.meta.get('me'))?.value as PlayerId | undefined;
    const mine = players.find((p) => p.id === me);
    if (mine) {
      const { error } = await supabase().from('profiles').update({ name: mine.name }).eq('slot', mine.id);
      if (error) fail(error);
    }
    await this.local.savePlayers(players);
  }

  getSeason() {
    return this.local.getSeason();
  }

  setSeason(season: number) {
    return this.local.setSeason(season);
  }

  async saveCalendar(season: number, races: Race[], drivers: Driver[], teams: Team[]) {
    const sb = supabase();
    // Rennen einzeln speichern: begonnene Sessions schützt der Server, ein abgelehntes
    // Rennen soll die übrigen nicht blockieren.
    const { error } = await sb.from('races').upsert(races.map(raceToRow));
    if (error) {
      for (const r of races) await sb.from('races').upsert(raceToRow(r));
    }
    if (drivers.length) {
      const { error: e } = await sb.from('drivers').upsert(drivers.map(driverToRow));
      if (e) fail(e);
    }
    if (teams.length) {
      const { error: e } = await sb.from('teams').upsert(teams.map(teamToRow));
      if (e) fail(e);
    }
    await this.local.saveCalendar(season, races, drivers, teams);
  }

  /** Testrennen anlegen (für beide sichtbar) */
  async saveRace(race: Race) {
    const { error } = await supabase().from('races').upsert(raceToRow(race));
    if (error) fail(error);
    await db.races.put(race);
    requestReplan();
  }

  async deleteRace(raceId: string) {
    const { error } = await supabase().from('races').delete().eq('id', raceId);
    if (error) fail(error);
    await db.races.delete(raceId);
  }

  async setDriverVisibility(season: number, driverId: string, visible: boolean | undefined) {
    const key = `driverOverrides:${season}`;
    const current = ((await db.meta.get(key))?.value as Record<string, boolean> | undefined) ?? {};
    const next = { ...current };
    if (visible === undefined) delete next[driverId];
    else next[driverId] = visible;
    const { error } = await supabase().from('meta').upsert({ key, value: next, updated_at: new Date().toISOString() });
    if (error) fail(error);
    await db.meta.put({ key, value: next });
  }

  saveTip(input: Omit<Tip, 'id' | 'updatedAt'>): Promise<Tip> {
    const id = tipId(input.sessionId, input.playerId);
    return this.serial(id, async () => {
      const sb = supabase();
      const { data, error } = await sb
        .from('tips')
        .upsert(tipToRow(input), { onConflict: 'session_id,player' })
        .select()
        .single<TipRow>();
      if (error) fail(error);

      // Driver of the Day separat (eigener Tippschluss)
      const existing = await db.tips.get(id);
      let dotd: DotdRow | undefined;
      const want = input.bonus?.driverOfTheDay;
      if (want !== existing?.bonus?.driverOfTheDay && (want || existing?.bonus?.driverOfTheDay)) {
        const res = await sb
          .from('dotd_tips')
          .upsert({ session_id: input.sessionId, player: input.playerId, driver_id: want ?? null }, { onConflict: 'session_id,player' })
          .select()
          .single<DotdRow>();
        if (res.error) fail(res.error);
        dotd = res.data;
      } else if (existing?.bonus?.driverOfTheDay) {
        dotd = { id, session_id: input.sessionId, player: input.playerId, driver_id: existing.bonus.driverOfTheDay, updated_at: existing.updatedAt };
      }
      const tip = mergeTip(input.sessionId, input.playerId, data, dotd);
      await db.tips.put(tip);
      return tip;
    });
  }

  saveDriverOfTheDay(sessionId: string, playerId: PlayerId, driverId: string | undefined): Promise<Tip> {
    const id = tipId(sessionId, playerId);
    return this.serial(id, async () => {
      const { data, error } = await supabase()
        .from('dotd_tips')
        .upsert({ session_id: sessionId, player: playerId, driver_id: driverId ?? null }, { onConflict: 'session_id,player' })
        .select()
        .single<DotdRow>();
      if (error) fail(error);
      const existing = await db.tips.get(id);
      const tip: Tip = {
        id,
        sessionId,
        playerId,
        order: existing?.order ?? [],
        bonus: { ...existing?.bonus, driverOfTheDay: data.driver_id ?? undefined },
        updatedAt: data.updated_at,
      };
      await db.tips.put(tip);
      return tip;
    });
  }

  saveSeasonTip(input: Omit<SeasonTip, 'id' | 'updatedAt'>): Promise<SeasonTip> {
    return this.serial(`season:${input.season}:${input.playerId}`, async () => {
      const { data, error } = await supabase()
        .from('season_tips')
        .upsert(
          { season: input.season, player: input.playerId, data: { championDriverId: input.championDriverId, championTeamId: input.championTeamId } },
          { onConflict: 'season,player' },
        )
        .select()
        .single<{ updated_at: string }>();
      if (error) fail(error);
      const tip: SeasonTip = { ...input, id: `${input.season}:${input.playerId}`, updatedAt: data.updated_at };
      await db.seasonTips.put(tip);
      return tip;
    });
  }

  saveResult(result: Omit<SessionResult, 'updatedAt'>) {
    return this.serial(`result:${result.sessionId}`, async () => {
      const { data, error } = await supabase()
        .from('results')
        .upsert({ session_id: result.sessionId, data: { order: result.order, bonus: result.bonus }, source: result.source })
        .select()
        .single<{ updated_at: string }>();
      if (error) fail(error);
      await db.results.put({ ...result, updatedAt: data.updated_at });
    });
  }

  async saveSeasonResult(result: SeasonResult) {
    const { season, ...data } = result;
    const { error } = await supabase().from('season_results').upsert({ season, data });
    if (error) fail(error);
    await db.seasonResults.put(result);
  }

  async sendMessage(from: PlayerId, to: PlayerId, text: string) {
    const trimmed = text.trim().slice(0, 280);
    if (!trimmed) return;
    const { data, error } = await supabase()
      .from('messages')
      .insert({ from_player: from, to_player: to, text: trimmed })
      .select()
      .single<MessageRow>();
    if (error) fail(error);
    await db.messages.put(messageFromRow(data));
  }

  async markMessagesRead(to: PlayerId) {
    const unread = await db.messages.where('to').equals(to).filter((m) => !m.readAt).count();
    if (!unread) return;
    const now = new Date().toISOString();
    const { error } = await supabase().from('messages').update({ read_at: now }).eq('to_player', to).is('read_at', null);
    if (error) return; // offline: später erneut
    await db.messages.where('to').equals(to).filter((m) => !m.readAt).modify({ readAt: now });
  }

  /** Online: nur den lokalen Zwischenspeicher leeren – Serverdaten bleiben */
  async resetAll() {
    await this.local.resetAll();
  }
}
