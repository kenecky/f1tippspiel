import { useEffect, useState } from 'react';
import { Card, sortDrivers } from '../components/ui';
import { useAllDrivers, useCalendarSyncedAt, usePlayers, useSeason, useTeams } from '../data/queries';
import { repo } from '../data/repo';
import { db } from '../data/db';
import { demoRace } from '../data/fallback';
import { ensureDrivers, syncSeason } from '../data/sync';
import { RULES } from '../domain/rules';
import type { Player } from '../domain/types';
import { fmtDateTime } from '../format';
import { useMe } from '../hooks';
import { useLiveQuery } from 'dexie-react-hooks';
import { CLOUD } from '../config';
import { supabase } from '../data/supabase';
import { pullAll } from '../data/cloudSync';
import { driverToRow, teamToRow } from '../data/cloudMapping';

export function MorePage() {
  const { me: ME } = useMe();
  const season = useSeason();
  const testCount = useLiveQuery(
    async () => (season ? db.races.where('season').equals(season).filter((r) => r.round >= 900).count() : 0),
    [season],
  ) ?? 0;
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    if (CLOUD) supabase().auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);
  const players = usePlayers();
  const synced = useCalendarSyncedAt(season);
  const [names, setNames] = useState<Player[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Namen nur beim ersten Laden übernehmen (danach ist das Formular führend)
  useEffect(() => {
    if (players && names.length === 0) setNames(players);
  }, [players, names.length]);

  if (!season || !players) return <p className="muted">Lade…</p>;

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      setMsg(await fn());
    } catch (e) {
      setMsg(`Fehler: ${(e as Error).message}`);
    }
    setBusy(false);
  };

  return (
    <div className="stack">
      <h1>Mehr</h1>

      <Card>
        <h3>Spieler</h3>
        {names.filter((p) => p.id === ME).map((p) => (
          <label key={p.id} className="field">
            <span>Dein Name</span>
            <input
              value={p.name}
              maxLength={16}
              onChange={(e) => {
                const next = names.map((n) => (n.id === p.id ? { ...n, name: e.target.value } : n));
                setNames(next);
                // Sofort speichern; ein leerer Name wird beim Verlassen des Feldes ersetzt
                repo.savePlayers(next);
              }}
              onBlur={() => {
                const next = names.map((n) => ({ ...n, name: n.name.trim() || 'Spieler 1' }));
                setNames(next);
                repo.savePlayers(next);
              }}
            />
          </label>
        ))}
        {names.filter((p) => p.id !== ME).map((p) => (
          <div key={p.id} className="field">
            <span>Gegner:in</span>
            <p className="readonly">{p.name}</p>
            <small className="muted">Den Namen legt die andere Person selbst fest (ab der Server-Version).</small>
          </div>
        ))}
      </Card>

      <Card>
        <h3>Saison & Daten</h3>
        <label className="field">
          <span>Saison</span>
          <select value={season} onChange={(e) => run(async () => { const s = Number(e.target.value); await repo.setSeason(s); return (await syncSeason(s)).message; })}>
            {[season - 1, season, season + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <p className="small muted">Kalender-Stand: {synced ? fmtDateTime(synced) : 'noch nie geladen'}</p>
        <button className="btn" disabled={busy} onClick={() => run(async () => (await syncSeason(season)).message)}>🔄 Kalender & Fahrer neu laden</button>
      </Card>

      <DriversCard season={season} />

      <Card>
        <h3>🧪 Testrennen</h3>
        <p className="small muted">
          {CLOUD ? 'Testrennen sind für euch beide sichtbar. ' : ''}Ergebnisse von Testrennen tragt ihr selbst ein.
        </p>
        <div className="test-options">
          <button className="btn" disabled={busy} onClick={() => run(() => createTestRace(season, 'quick'))}>
            <b>⚡ Schnelltest</b>
            <small>Sessions in 2, 5, 10 und 30 Min.</small>
          </button>
          <button className="btn" disabled={busy} onClick={() => run(() => createTestRace(season, 'weekend'))}>
            <b>📅 Test-Wochenende</b>
            <small>Ab morgen: Sa 18:30 SQ · So 12:00 S, 16:00 Q · Mo 15:00 R</small>
          </button>
        </div>
        {testCount > 0 && (
          <button className="btn danger" disabled={busy} onClick={() => {
            if (confirm(`Alle ${testCount} Testrennen löschen?`)) run(() => deleteTestRaces(season));
          }}>Testrennen löschen ({testCount})</button>
        )}
      </Card>

      {CLOUD ? (
        <Card>
          <h3>Konto</h3>
          <p className="small muted">Angemeldet als {email ?? '…'}</p>
          <button className="btn" disabled={busy} onClick={() => run(async () => { await pullAll(); return 'Daten neu geladen.'; })}>🔄 Daten vom Server neu laden</button>
          <button className="btn danger" disabled={busy} onClick={() => run(async () => {
            await supabase().auth.signOut();
            await repo.resetAll();
            return '';
          })}>Abmelden</button>
        </Card>
      ) : (
        <Card>
          <h3>Lokale Daten</h3>
          <button className="btn danger" disabled={busy} onClick={() => {
            if (confirm('Wirklich ALLE lokalen Daten löschen (Tipps, Ergebnisse, Nachrichten)?')) {
              run(async () => { await repo.resetAll(); location.reload(); return ''; });
            }
          }}>Alle Daten löschen</button>
        </Card>
      )}

      {msg && <p className="ok">{msg}</p>}

      <Card>
        <h3>Spielregeln</h3>
        <ul className="rules">
          <li>Qualifying & Sprint-Qualifying: Top {RULES.tipDepth.quali}</li>
          <li>Sprint: Top {RULES.tipDepth.sprint}</li>
          <li>Rennen: Top {RULES.tipDepth.race} – zählt doppelt</li>
          <li>{RULES.pointsDriverInTop} Punkt pro Fahrer, der in den Top {RULES.tipDepth.sprint} (Sprint) bzw. Top {RULES.tipDepth.quali} (SQ, Q und R) landet.</li>
          <li>{RULES.pointsExactPosition} weitere Punkte, wenn die Position exakt stimmt</li>
          <li>Rennen-Bonus: Schnellste Runde +{RULES.bonusPoints.fastestLap}, Driver of the Day +{RULES.bonusPoints.driverOfTheDay}, SC/VSC +{RULES.bonusPoints.safetyCar}</li>
          <li>Saison: Fahrer- und Team-Weltmeister – je {RULES.seasonPoints.championDriver} Punkte</li>
          <li>Tippschluss = Sessionbeginn. Nur DOTD = {RULES.driverOfTheDayWindowMinutes} Min. nach Rennstart. Gegnertipps erst nach Tippschluss sichtbar.</li>
        </ul>
      </Card>
      <p className="small muted center">Undercut v{__APP_VERSION__} · {CLOUD ? 'Online' : 'Testmodus (lokale Daten)'}</p>
    </div>
  );
}

function DriversCard({ season }: { season: number }) {
  const drivers = useAllDrivers(season);
  const teams = useTeams(season);
  const [open, setOpen] = useState(false);
  if (!drivers) return null;

  const visible = drivers.filter((d) => d.visible).length;
  const reserves = drivers.filter((d) => d.regular === false).length;
  const teamName = (id?: string) => teams?.find((t) => t.id === id)?.name ?? '–';

  return (
    <Card>
      <button className="row plain" onClick={() => setOpen(!open)} aria-expanded={open}>
        <h3>🏎️ Fahrer ({visible} aktiv)</h3>
        <span className="muted">{open ? '▲' : '▼'}</span>
      </button>
      <p className="small muted">
        Ersatzfahrer werden automatisch erkannt (letzte 3 Rennen, 2 Fahrer pro Team)
        {reserves > 0 ? ` – ${reserves} ausgeblendet` : ''}. Hier kannst du Fahrer von Hand ein- oder ausblenden.
      </p>
      {open && (
        <ul className="driver-admin">
          {sortDrivers(drivers).map((d) => (
            <li key={d.id} className={`team-${d.teamId ?? 'none'} ${d.visible ? '' : 'off'}`}>
              <label>
                <input
                  type="checkbox"
                  checked={d.visible}
                  onChange={(e) => repo.setDriverVisibility(season, d.id, e.target.checked === (d.regular !== false) ? undefined : e.target.checked)}
                />
                <span className="driver"><b>{d.code}</b> {d.firstName} {d.lastName}</span>
              </label>
              <small className="muted">
                {teamName(d.teamId)}
                {d.regular === false && ' · Ersatz'}
                {d.overridden && ' · manuell'}
              </small>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Testrennen anlegen – online für beide sichtbar */
async function createTestRace(season: number, mode: 'quick' | 'weekend'): Promise<string> {
  const rounds = (await db.races.where('season').equals(season).toArray()).map((r) => r.round).filter((r) => r >= 900);
  const round = rounds.length ? Math.max(...rounds) + 1 : 900;
  await ensureDrivers(season);
  const race = demoRace(season, round, mode);
  if (CLOUD) {
    // Fahrerliste auch auf dem Server sicherstellen (vor Saisonstart gibt es sie evtl. nur lokal)
    const { count } = await supabase().from('drivers').select('pk', { count: 'exact', head: true }).eq('season', season);
    if (!count) {
      const drivers = await db.drivers.where('season').equals(season).toArray();
      const teams = await db.teams.where('season').equals(season).toArray();
      await supabase().from('drivers').upsert(drivers.map(({ pk: _pk, ...d }) => driverToRow(d)));
      await supabase().from('teams').upsert(teams.map(({ pk: _pk, ...t }) => teamToRow(t)));
    }
    await repo.saveRace!(race);
  } else {
    await db.races.put(race);
  }
  return `${race.name} angelegt – siehe Start bzw. Tipps.`;
}

async function deleteTestRaces(season: number): Promise<string> {
  const tests = await db.races.where('season').equals(season).filter((r) => r.round >= 900).toArray();
  for (const r of tests) {
    if (CLOUD) await repo.deleteRace!(r.id);
    else await db.races.delete(r.id);
  }
  return `${tests.length} Testrennen gelöscht.`;
}
