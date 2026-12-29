# Supabase einrichten (Online-Modus mit Login)

Dauer: ca. 10 Minuten. Kosten: keine (Free-Plan reicht für zwei Personen).

## 1. Projekt anlegen
1. Auf **supabase.com** ein Konto erstellen (geht auch mit dem GitHub-Login).
2. **New project**
   - Name: `undercut`
   - Database Password: ein sicheres Passwort, gut aufheben (wird später nicht gebraucht)
   - Region: **Central EU (Frankfurt)**
3. Warten, bis das Projekt bereit ist (ca. 1–2 Minuten).

## 2. Datenbank anlegen
1. Links **SQL Editor** → **New query**
2. Den kompletten Inhalt von [`supabase/schema.sql`](../supabase/schema.sql) einfügen → **Run**
   (Meldung „Success. No rows returned“ ist richtig.)

## 3. Euch beide freischalten
Im SQL Editor eine neue Abfrage mit euren echten E-Mail-Adressen ausführen:

```sql
insert into public.allowed_players (email, slot) values
  ('deine@email.de',     'p1'),
  ('freundin@email.de',  'p2');
```

Nur diese beiden Adressen können ein Konto anlegen.

## 4. Login vereinfachen
**Authentication** → **Sign In / Providers** → **Email**:
- **Confirm email** ausschalten → speichern.

(Sonst muss jede Person erst einen Link in einer Bestätigungs-Mail öffnen. Wer das
behalten möchte: unter **Authentication → URL Configuration** als **Site URL**
`https://kenecky.github.io/f1tippspiel/` eintragen.)

## 5. Zugangsdaten für die App
**Project Settings** → **API Keys** bzw. **Data API**:
- **Project URL** (z. B. `https://abcdefgh.supabase.co`)
- **anon / publishable key** (beginnt mit `eyJ…` oder `sb_publishable_…`)

Beide Werte sind für die App gedacht und dürfen öffentlich sein – geschützt wird
über die Regeln in der Datenbank. Den **service_role / secret key** niemals weitergeben.

Eintragen auf eine von zwei Arten:
- **Variante A:** Werte an Claude geben, Claude trägt sie in `src/config.ts` ein.
- **Variante B:** Im GitHub-Repo **Settings → Secrets and variables → Actions → Variables**
  zwei Variablen anlegen: `SUPABASE_URL` und `SUPABASE_ANON_KEY`. Danach den Workflow
  „Deploy to GitHub Pages“ neu starten.

## 6. Loslegen
1. App öffnen (ggf. zweimal neu laden), es erscheint die Anmeldung.
2. Jede Person: E-Mail + Passwort eingeben → **Konto erstellen**.
3. Unter **Mehr → Testrennen** ein Schnelltest- oder Test-Wochenende anlegen – beide sehen es.

## Gut zu wissen
- **Pausierung im Free-Plan:** Supabase pausiert kostenlose Projekte nach ca. einer Woche
  ohne Nutzung (z. B. in der Winterpause). Dann im Supabase-Dashboard auf **Restore** klicken.
- **Schema-Updates:** Wenn sich `supabase/schema.sql` ändert, einfach erneut im SQL Editor
  ausführen – das Skript ist wiederholbar und löscht keine Daten.
- **Tests:** `supabase/tests.sql` prüft Tippschluss und Rechte (lokal gegen PostgreSQL).
