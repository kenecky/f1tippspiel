import { useEffect, useRef, useState } from 'react';
import { CLOUD } from './config';
import { supabase } from './data/supabase';
import { loadMe, pullAll, pullTipStatus, scheduleVisibilityRefresh, subscribeRealtime } from './data/cloudSync';
import { LoginPage } from './pages/LoginPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { PlayerId } from './domain/types';
import { ComicIcon, COLORS } from './components/ComicIcon';
import { SWIPE_ORDER, useSwipeNav } from './components/useSwipeNav';
import { ActivePlayerContext, ME, PageActiveContext, useOnline } from './hooks';
import { LocalRepository } from './data/localRepository';
import { href, useRoute } from './router';
import { usePlayers, useSeason, useUnreadCount } from './data/queries';
import { syncSeason, ensureDrivers } from './data/sync';
import { db } from './data/db';
import { HomePage } from './pages/HomePage';
import { CalendarPage } from './pages/CalendarPage';
import { RacePage } from './pages/RacePage';
import { TipPage } from './pages/TipPage';
import { ResultPage } from './pages/ResultPage';
import { StandingsPage } from './pages/StandingsPage';
import { RadioPage } from './pages/RadioPage';
import { MorePage } from './pages/MorePage';

const logo = `${import.meta.env.BASE_URL}favicon.svg`;

/** Erhöhen, wenn gespeicherte Stammdaten neu geladen werden müssen */
const DATA_VERSION = 3;

export function App() {
  return CLOUD ? <CloudGate /> : <Shell me={ME} />;
}

/**
 * Online-Modus: Login, Profil (Spielerplatz) laden, Daten abgleichen,
 * Live-Updates abonnieren. Danach die eigentliche App.
 */
function CloudGate() {
  const [phase, setPhase] = useState<'loading' | 'login' | 'ready' | 'noprofile'>('loading');
  const [me, setMe] = useState<PlayerId>('p1');

  useEffect(() => {
    let cancelled = false;
    const start = async (userId: string) => {
      const cachedUser = (await db.meta.get('cloudUser'))?.value as string | undefined;
      if (cachedUser && cachedUser !== userId) await new LocalRepository().resetAll(); // anderer Nutzer
      const cachedMe = (await db.meta.get('me'))?.value as PlayerId | undefined;
      if (cachedUser === userId && cachedMe) {
        // Schneller Start (auch offline) mit lokalem Stand, Abgleich im Hintergrund
        setMe(cachedMe);
        setPhase('ready');
        loadMe().then((slot) => slot && !cancelled && setMe(slot)).catch(() => undefined);
        pullAll().catch(() => undefined);
        return;
      }
      const slot = await loadMe().catch(() => null);
      if (cancelled) return;
      if (!slot) return setPhase('noprofile');
      await db.meta.put({ key: 'cloudUser', value: userId });
      await pullAll().catch(() => undefined);
      if (cancelled) return;
      setMe(slot);
      setPhase('ready');
    };
    supabase().auth.getSession().then(({ data }) => {
      if (data.session) start(data.session.user.id);
      else setPhase('login');
    });
    const { data: sub } = supabase().auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) {
        setPhase((p) => (p === 'ready' ? p : 'loading'));
        start(session.user.id);
      }
      if (event === 'SIGNED_OUT') setPhase('login');
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  // Live-Updates, zeitgesteuertes Nachladen, Abgleich beim Zurückkehren in die App
  useEffect(() => {
    if (phase !== 'ready') return;
    const stopRealtime = subscribeRealtime();
    const stopSchedule = scheduleVisibilityRefresh();
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - last > 30_000) {
        last = Date.now();
        pullAll().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    // Tippstatus des Gegners regelmäßig aktualisieren (vor Tippschluss gibt es keine Live-Events)
    const status = window.setInterval(() => {
      if (document.visibilityState === 'visible') pullTipStatus().catch(() => undefined);
    }, 60_000);
    return () => {
      clearInterval(status);
      stopRealtime();
      stopSchedule();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [phase]);

  if (phase === 'loading') return <div className="splash">Lade…</div>;
  if (phase === 'login') return <LoginPage />;
  if (phase === 'noprofile') {
    return (
      <div className="login">
        <h1 className="login-title">UNDERCUT</h1>
        <p className="center">Für dieses Konto ist kein Spielerplatz freigeschaltet.</p>
        <button className="btn" onClick={() => supabase().auth.signOut()}>Abmelden</button>
      </div>
    );
  }
  return <Shell me={me} />;
}

function Shell({ me }: { me: PlayerId }) {
  const topbarRef = useRef<HTMLElement>(null);

  // Höhe der Kopfzeile für sticky Elemente bereitstellen
  useEffect(() => {
    const el = topbarRef.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const route = useRoute();
  const season = useSeason();
  const players = usePlayers();
  const online = useOnline();
  const unread = useUnreadCount(me);

  // Beim ersten Start (oder wenn noch kein Kalender da ist) automatisch laden
  useEffect(() => {
    if (!season) return;
    (async () => {
      const synced = await db.meta.get(`calendarSyncedAt:${season}`);
      const version = (await db.meta.get('dataVersion'))?.value as number | undefined;
      const stale =
        !synced || (version ?? 0) < DATA_VERSION || Date.now() - new Date(synced.value as string).getTime() > 12 * 3600_000;
      if (stale && navigator.onLine) {
        const res = await syncSeason(season);
        if (res.ok) await db.meta.put({ key: 'dataVersion', value: DATA_VERSION });
      }
      else await ensureDrivers(season);
    })();
  }, [season]);

  const [page, ...params] = route;
  const mainRef = useRef<HTMLElement>(null);
  const isTopLevel = SWIPE_ORDER.includes(page ?? '') && params.length === 0;
  useSwipeNav(mainRef, page ?? '', isTopLevel);
  const renderPage = (key: string) => {
    switch (key) {
      case '': return <HomePage />;
      case 'kalender': return <CalendarPage />;
      case 'rennen': return <RacePage raceId={params[0]} />;
      case 'tipp': return <TipPage sessionId={params[0]} />;
      case 'ergebnis': return <ResultPage sessionId={params[0]} />;
      case 'wertung': return <StandingsPage />;
      case 'funk': return <RadioPage />;
      case 'mehr': return <MorePage />;
      default: return <HomePage />;
    }
  };

  // Hauptseiten: Nachbarn links/rechts vorab rendern (unsichtbar), damit sie beim
  // Wischen sofort da sind. Keys = Seitenname → beim Wechsel kein Neuaufbau.
  const pages: { key: string; role: 'prev' | 'current' | 'next' }[] = [];
  if (isTopLevel) {
    const i = SWIPE_ORDER.indexOf(page ?? '');
    if (i > 0) pages.push({ key: SWIPE_ORDER[i - 1], role: 'prev' });
    pages.push({ key: page ?? '', role: 'current' });
    if (i < SWIPE_ORDER.length - 1) pages.push({ key: SWIPE_ORDER[i + 1], role: 'next' });
  }
  const content = isTopLevel ? (
    pages.map(({ key, role }) => (
      <div
        key={`top:${key}`}
        className={`page ${role === 'current' ? 'current' : `peek peek-${role}`} ${key === 'funk' ? 'radio-page' : ''}`}
        aria-hidden={role !== 'current'}
        inert={role !== 'current' ? true : undefined}
      >
        <PageActiveContext.Provider value={role === 'current'}>
          <ErrorBoundary resetKey={key}>{renderPage(key)}</ErrorBoundary>
        </PageActiveContext.Provider>
      </div>
    ))
  ) : (
    <div key={`sub:${route.join('/')}`} className="page current">
      <ErrorBoundary resetKey={route.join('/')}>{renderPage(page ?? '')}</ErrorBoundary>
    </div>
  );

  const nav = [
    { key: '', label: 'Start', icon: <ComicIcon name="house" color={COLORS.yellow} size={28} /> },
    { key: 'kalender', label: 'Tipps', icon: <ComicIcon name="flag_checkered" color={COLORS.white} size={28} /> },
    { key: 'wertung', label: 'Wertung', icon: <ComicIcon name="trophy" color={COLORS.yellow} size={28} /> },
    { key: 'funk', label: 'Funk', icon: <ComicIcon name="headset" color={COLORS.teal} size={28} />, badge: unread },
    { key: 'mehr', label: 'Mehr', icon: <ComicIcon name="gear_six" color={COLORS.grey} size={28} /> },
  ];
  const activeNav = ['rennen', 'tipp', 'ergebnis'].includes(page ?? '') ? 'kalender' : page ?? '';

  return (
    <ActivePlayerContext.Provider value={{ me }}>
      <header className="topbar" ref={topbarRef}>
        <a href={href()} className="brand">
          <img src={logo} alt="" width={32} height={32} />
          <span>UNDERCUT</span>
        </a>
        <a href={href('mehr')} className={`chip ${me} active`}>{players?.find((p) => p.id === me)?.name ?? ''}</a>
        {!online && <div className="offline-banner">Offline – gespeicherte Daten werden angezeigt</div>}
      </header>
      <main ref={mainRef} className={`content ${page === 'funk' ? 'radio-mode' : ''}`}>{content}</main>
      <nav className="bottomnav">
        {nav.map((n) => (
          <a key={n.key} href={href(...(n.key ? [n.key] : []))} className={activeNav === n.key ? 'active' : ''}>
            <span className="icon">{n.icon}</span>
            <span>{n.label}</span>
            {!!n.badge && <span className="badge">{n.badge}</span>}
          </a>
        ))}
      </nav>
    </ActivePlayerContext.Provider>
  );
}
