import { describe, expect, it } from 'vitest';
import { cloudErrorMessage, mergeTips, tipToRow, type DotdRow, type TipRow } from './cloudMapping';

const tipRow = (session: string, player: 'p1' | 'p2', data: TipRow['data']): TipRow => ({
  id: `${session}:${player}`, session_id: session, player, data, updated_at: '2027-01-01T10:00:00Z',
});
const dotdRow = (session: string, player: 'p1' | 'p2', driver: string | null): DotdRow => ({
  id: `${session}:${player}`, session_id: session, player, driver_id: driver, updated_at: '2027-01-01T11:00:00Z',
});

describe('cloudMapping', () => {
  it('führt Tipp und Driver of the Day zusammen', () => {
    const [tip] = mergeTips([tipRow('s1', 'p1', { order: ['a', 'b'], bonus: { fastestLap: 'a', safetyCar: true } })], [dotdRow('s1', 'p1', 'x')]);
    expect(tip).toMatchObject({ id: 's1:p1', order: ['a', 'b'], bonus: { fastestLap: 'a', safetyCar: true, driverOfTheDay: 'x' } });
    expect(tip.updatedAt).toBe('2027-01-01T11:00:00Z');
  });

  it('DotD ohne Platzierungstipp ergibt Tipp mit leerer Reihenfolge', () => {
    const tips = mergeTips([], [dotdRow('s1', 'p2', 'ham')]);
    expect(tips).toEqual([expect.objectContaining({ playerId: 'p2', order: [], bonus: { driverOfTheDay: 'ham' } })]);
  });

  it('trennt Driver of the Day beim Speichern ab', () => {
    const row = tipToRow({ sessionId: 's1', playerId: 'p1', order: ['a'], bonus: { fastestLap: 'a', driverOfTheDay: 'x', safetyCar: false } });
    expect(row).toEqual({ session_id: 's1', player: 'p1', data: { order: ['a'], bonus: { fastestLap: 'a', safetyCar: false } } });
  });

  it('übersetzt Sperr-Fehler der Datenbank', () => {
    const e = cloudErrorMessage({ message: 'UNDERCUT_LOCKED: Die Session hat bereits begonnen – Tippen nicht mehr möglich.' });
    expect(e).toEqual({ locked: true, text: 'Die Session hat bereits begonnen – Tippen nicht mehr möglich.' });
    expect(cloudErrorMessage({ message: 'TypeError: Failed to fetch' }).text).toMatch(/Keine Verbindung/);
  });
});
