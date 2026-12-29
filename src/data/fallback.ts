import type { Driver, Race, Team } from '../domain/types';

/**
 * Fallback-Fahrerfeld 2026, falls die API (noch) nichts liefert.
 * Wird durch API-Daten überschrieben, sobald verfügbar.
 */
const GRID: [string, string, string, string, string, string][] = [
  // driverId, code, (Startnr. ungenutzt), first, last, teamId
  ['max_verstappen', 'VER', '1', 'Max', 'Verstappen', 'red_bull'],
  ['hadjar', 'HAD', '6', 'Isack', 'Hadjar', 'red_bull'],
  ['norris', 'NOR', '4', 'Lando', 'Norris', 'mclaren'],
  ['piastri', 'PIA', '81', 'Oscar', 'Piastri', 'mclaren'],
  ['leclerc', 'LEC', '16', 'Charles', 'Leclerc', 'ferrari'],
  ['hamilton', 'HAM', '44', 'Lewis', 'Hamilton', 'ferrari'],
  ['russell', 'RUS', '63', 'George', 'Russell', 'mercedes'],
  ['antonelli', 'ANT', '12', 'Andrea Kimi', 'Antonelli', 'mercedes'],
  ['alonso', 'ALO', '14', 'Fernando', 'Alonso', 'aston_martin'],
  ['stroll', 'STR', '18', 'Lance', 'Stroll', 'aston_martin'],
  ['albon', 'ALB', '23', 'Alexander', 'Albon', 'williams'],
  ['sainz', 'SAI', '55', 'Carlos', 'Sainz', 'williams'],
  ['gasly', 'GAS', '10', 'Pierre', 'Gasly', 'alpine'],
  ['colapinto', 'COL', '43', 'Franco', 'Colapinto', 'alpine'],
  ['ocon', 'OCO', '31', 'Esteban', 'Ocon', 'haas'],
  ['bearman', 'BEA', '87', 'Oliver', 'Bearman', 'haas'],
  ['lawson', 'LAW', '30', 'Liam', 'Lawson', 'rb'],
  ['arvid_lindblad', 'LIN', '41', 'Arvid', 'Lindblad', 'rb'],
  ['hulkenberg', 'HUL', '27', 'Nico', 'Hülkenberg', 'audi'],
  ['bortoleto', 'BOR', '5', 'Gabriel', 'Bortoleto', 'audi'],
  ['perez', 'PER', '11', 'Sergio', 'Pérez', 'cadillac'],
  ['bottas', 'BOT', '77', 'Valtteri', 'Bottas', 'cadillac'],
];

/** Reihenfolge = Konstrukteurs-WM 2025 (Cadillac neu) */
const TEAMS: [string, string][] = [
  ['mclaren', 'McLaren'], ['mercedes', 'Mercedes'], ['red_bull', 'Red Bull'], ['ferrari', 'Ferrari'],
  ['williams', 'Williams'], ['rb', 'Racing Bulls'], ['aston_martin', 'Aston Martin'], ['haas', 'Haas'],
  ['audi', 'Audi'], ['alpine', 'Alpine'], ['cadillac', 'Cadillac'],
];

export function fallbackDrivers(season: number): Driver[] {
  return GRID.map(([id, code, , firstName, lastName, teamId]) => ({
    id, season, code, number: '', firstName, lastName, teamId,
  }));
}

export function fallbackTeams(season: number): Team[] {
  return TEAMS.map(([id, name], i) => ({ id, season, name, standing: i + 1 }));
}

/**
 * Test-Wochenende (Sprint-Format), Runden ≥ 900 sind Testdaten.
 *  - quick:   Sessions in 2 / 5 / 10 / 30 Minuten – Sperre sofort sichtbar
 *  - weekend: realistisch über drei Tage ab morgen (Ortszeit)
 */
export function demoRace(season: number, round = 900, mode: 'quick' | 'weekend' = 'quick'): Race {
  const id = `${season}-${round}`;
  let starts: [string, string, string, string];
  if (mode === 'quick') {
    const now = Date.now();
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    starts = [at(2), at(5), at(10), at(30)];
  } else {
    const day = (offset: number, h: number, m = 0) => {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      d.setHours(h, m, 0, 0);
      return d.toISOString();
    };
    starts = [day(1, 18, 30), day(2, 12), day(2, 16), day(3, 15)];
  }
  const n = round - 899;
  return {
    id,
    season,
    round,
    name: n > 1 ? `Test Grand Prix ${n}` : 'Test Grand Prix',
    circuit: 'Testring',
    locality: mode === 'quick' ? 'Schnelltest' : 'Test-Wochenende',
    country: 'Testland',
    sessions: [
      { id: `${id}-sprintQuali`, type: 'sprintQuali', start: starts[0] },
      { id: `${id}-sprint`, type: 'sprint', start: starts[1] },
      { id: `${id}-quali`, type: 'quali', start: starts[2] },
      { id: `${id}-race`, type: 'race', start: starts[3] },
    ],
  };
}
