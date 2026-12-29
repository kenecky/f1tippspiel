import type { Driver, Message, PlayerId, Race, SeasonResult, SeasonTip, SessionResult, Team, Tip } from '../domain/types';

/**
 * Übersetzung zwischen Datenbankzeilen (Supabase) und App-Typen.
 * Reine Funktionen – getestet in cloudMapping.test.ts.
 */

export interface TipRow { id: string; session_id: string; player: PlayerId; data: { order?: string[]; bonus?: { fastestLap?: string; safetyCar?: boolean } }; updated_at: string }
export interface DotdRow { id: string; session_id: string; player: PlayerId; driver_id: string | null; updated_at: string }
export interface ResultRow { session_id: string; data: { order?: string[]; bonus?: SessionResult['bonus'] }; source: 'api' | 'manual'; updated_at: string }
export interface SeasonTipRow { id: string; season: number; player: PlayerId; data: { championDriverId?: string; championTeamId?: string }; updated_at: string }
export interface SeasonResultRow { season: number; data: { championDriverId?: string; championTeamId?: string } }
export interface MessageRow { id: number; from_player: PlayerId; to_player: PlayerId; text: string; sent_at: string; read_at: string | null }
export interface ProfileRow { id: string; slot: PlayerId; name: string }
export interface RaceRow { id: string; season: number; round: number; name: string; circuit: string; locality: string; country: string; sessions: Race['sessions'] }
export interface KeyedRow<T> { pk: string; season: number; data: T }

export const tipId = (sessionId: string, player: PlayerId) => `${sessionId}:${player}`;

/** Tipp-Zeile und DotD-Zeile zu einem App-Tipp zusammenführen */
export function mergeTip(sessionId: string, player: PlayerId, tip?: TipRow, dotd?: DotdRow): Tip {
  const bonus: Tip['bonus'] = { ...(tip?.data.bonus ?? {}) };
  if (dotd?.driver_id) bonus.driverOfTheDay = dotd.driver_id;
  const hasBonus = Object.values(bonus).some((v) => v !== undefined && v !== null);
  return {
    id: tipId(sessionId, player),
    sessionId,
    playerId: player,
    order: tip?.data.order ?? [],
    bonus: hasBonus ? bonus : undefined,
    updatedAt: [tip?.updated_at, dotd?.updated_at].filter(Boolean).sort().at(-1) ?? new Date(0).toISOString(),
  };
}

/** Alle Tipp- und DotD-Zeilen zu App-Tipps zusammenführen */
export function mergeTips(tips: TipRow[], dotds: DotdRow[]): Tip[] {
  const keys = new Map<string, { sessionId: string; player: PlayerId }>();
  for (const r of [...tips, ...dotds]) keys.set(tipId(r.session_id, r.player), { sessionId: r.session_id, player: r.player });
  const tipMap = new Map(tips.map((t) => [tipId(t.session_id, t.player), t]));
  const dotdMap = new Map(dotds.map((d) => [tipId(d.session_id, d.player), d]));
  return [...keys.entries()].map(([id, k]) => mergeTip(k.sessionId, k.player, tipMap.get(id), dotdMap.get(id)));
}

/** App-Tipp in die Tipp-Zeile (ohne Driver of the Day) aufteilen */
export function tipToRow(tip: Pick<Tip, 'sessionId' | 'playerId' | 'order' | 'bonus'>) {
  const bonus: { fastestLap?: string; safetyCar?: boolean } = {};
  if (tip.bonus?.fastestLap) bonus.fastestLap = tip.bonus.fastestLap;
  if (tip.bonus?.safetyCar !== undefined) bonus.safetyCar = tip.bonus.safetyCar;
  return {
    session_id: tip.sessionId,
    player: tip.playerId,
    data: { order: tip.order, ...(Object.keys(bonus).length ? { bonus } : {}) },
  };
}

export const resultFromRow = (r: ResultRow): SessionResult => ({
  sessionId: r.session_id,
  order: r.data.order ?? [],
  bonus: r.data.bonus,
  source: r.source,
  updatedAt: r.updated_at,
});

export const seasonTipFromRow = (r: SeasonTipRow): SeasonTip => ({
  id: `${r.season}:${r.player}`,
  season: r.season,
  playerId: r.player,
  championDriverId: r.data.championDriverId,
  championTeamId: r.data.championTeamId,
  updatedAt: r.updated_at,
});

export const seasonResultFromRow = (r: SeasonResultRow): SeasonResult => ({ season: r.season, ...r.data });

export const messageFromRow = (r: MessageRow): Message => ({
  id: r.id,
  from: r.from_player,
  to: r.to_player,
  text: r.text,
  sentAt: r.sent_at,
  readAt: r.read_at ?? undefined,
});

export const raceFromRow = (r: RaceRow): Race => ({
  id: r.id, season: r.season, round: r.round, name: r.name, circuit: r.circuit,
  locality: r.locality, country: r.country, sessions: r.sessions,
});

export const raceToRow = (r: Race): RaceRow => ({
  id: r.id, season: r.season, round: r.round, name: r.name, circuit: r.circuit,
  locality: r.locality, country: r.country, sessions: r.sessions,
});

export const driverToRow = (d: Driver): KeyedRow<Driver> => ({ pk: `${d.season}:${d.id}`, season: d.season, data: d });
export const teamToRow = (t: Team): KeyedRow<Team> => ({ pk: `${t.season}:${t.id}`, season: t.season, data: t });

/** Fehlermeldungen der Datenbank in verständliche Texte übersetzen */
export function cloudErrorMessage(error: { message?: string } | null | undefined): { locked: boolean; text: string } {
  const msg = error?.message ?? '';
  const m = msg.match(/UNDERCUT_([A-Z_]+):\s*(.*)$/s);
  if (m) return { locked: m[1] === 'LOCKED', text: m[2].trim() };
  if (/Failed to fetch|NetworkError|network|fetch/i.test(msg)) {
    return { locked: false, text: 'Keine Verbindung – nicht gespeichert. Bitte online erneut versuchen.' };
  }
  if (/row-level security/i.test(msg)) return { locked: false, text: 'Keine Berechtigung für diese Änderung.' };
  return { locked: false, text: msg || 'Unbekannter Fehler.' };
}
