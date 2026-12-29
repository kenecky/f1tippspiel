import { useState } from 'react';
import { supabase } from '../data/supabase';

const logo = `${import.meta.env.BASE_URL}favicon.svg`;

function authMessage(msg: string): string {
  if (/UNDERCUT_NOT_ALLOWED|Database error saving new user/i.test(msg)) return 'Diese E-Mail-Adresse ist nicht freigeschaltet.';
  if (/Invalid login credentials/i.test(msg)) return 'E-Mail oder Passwort falsch.';
  if (/Email not confirmed/i.test(msg)) return 'E-Mail noch nicht bestätigt – bitte den Link in der Bestätigungs-Mail öffnen.';
  if (/already registered|already exists/i.test(msg)) return 'Für diese E-Mail gibt es schon ein Konto – bitte anmelden.';
  if (/Password should be at least/i.test(msg)) return 'Das Passwort muss mindestens 6 Zeichen haben.';
  if (/Failed to fetch|network/i.test(msg)) return 'Keine Verbindung zum Server.';
  return msg;
}

/** Anmeldung bzw. Konto erstellen (nur freigeschaltete E-Mail-Adressen) */
export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (mode: 'in' | 'up') => {
    if (!email.trim() || !password) return setMsg({ ok: false, text: 'Bitte E-Mail und Passwort eingeben.' });
    setBusy(true);
    setMsg(null);
    const auth = supabase().auth;
    const res = mode === 'in'
      ? await auth.signInWithPassword({ email: email.trim(), password })
      : await auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: window.location.origin + window.location.pathname } });
    setBusy(false);
    if (res.error) return setMsg({ ok: false, text: authMessage(res.error.message) });
    if (mode === 'up' && !res.data.session) {
      setMsg({ ok: true, text: 'Konto erstellt! Bitte bestätige deine E-Mail über den Link im Postfach und melde dich dann an.' });
    }
  };

  return (
    <div className="login">
      <img src={logo} alt="" width={96} height={96} className="login-logo" />
      <h1 className="login-title">UNDERCUT</h1>
      <p className="muted center">Das F1-Tippduell für zwei.</p>
      <form className="card login-card" onSubmit={(e) => { e.preventDefault(); run('in'); }}>
        <label className="field">
          <span>E-Mail</span>
          <input type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Passwort</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {msg && <p className={`small ${msg.ok ? 'ok' : 'error'}`}>{msg.text}</p>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Moment…' : 'Anmelden'}</button>
        <button type="button" className="btn block" disabled={busy} onClick={() => run('up')}>Konto erstellen</button>
        <p className="small muted center">Nur freigeschaltete E-Mail-Adressen können ein Konto erstellen.</p>
      </form>
    </div>
  );
}
