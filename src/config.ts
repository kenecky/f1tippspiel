/**
 * Verbindung zu Supabase.
 *
 * Die Werte kommen aus den Build-Variablen VITE_SUPABASE_URL und
 * VITE_SUPABASE_ANON_KEY (GitHub: Settings → Secrets and variables → Actions →
 * Variables) oder aus den Konstanten unten. Der „anon“/„publishable“ Key ist
 * öffentlich gedacht – der Schutz liegt in den Regeln der Datenbank (RLS).
 *
 * Ohne Werte läuft die App wie bisher rein lokal (Testmodus).
 */
const FALLBACK_URL = 'https://qxsyrgpdqahhsjkdgrds.supabase.co';
const FALLBACK_ANON_KEY = 'sb_publishable_0arAlzV-mvfKqA-W_0UQGQ_35kVgHs9';

export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL || FALLBACK_URL;
export const SUPABASE_ANON_KEY: string = import.meta.env.VITE_SUPABASE_ANON_KEY || FALLBACK_ANON_KEY;

/** true = Online-Modus mit Login und gemeinsamer Datenbank */
export const CLOUD = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
