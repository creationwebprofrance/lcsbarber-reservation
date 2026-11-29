import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { clearProIntent, markProIntent, useReviews, useSession } from './data';
import { ArrowRight, Pause, Play, Home, MapPin, Check, Star, BadgeCheck, Car } from 'lucide-react';
import { HowItWorks, TripShowcase, IdfBand, ProBand, Faq, useScrollReveal } from './landing-sections';
import { BladeIntro } from './intro';
import { ReviewsBand } from './reviews-band';
import { BladeButton } from './common';
import { useBladePreferences } from './preferences';
import { SiteNav, SiteFooter, useHashScroll } from './site-nav';

function GoogleMark() {
  return <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>;
}

function HeroVideo() {
  const {t}=useBladePreferences();
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const v = ref.current; if (!v) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { v.pause(); setPlaying(false); return; }
    // En mode économie d'énergie (iPhone), la lecture automatique est refusée : on relance toutes les vidéos
    // muettes de la page au premier contact de l'utilisateur (toucher, clic, touche) et au retour sur l'onglet.
    const kick = () => {
      document.querySelectorAll<HTMLVideoElement>('.bl2 video').forEach(el => { if (el.paused && el.dataset.userPaused !== '1') void el.play().catch(() => {}); });
    };
    const events = ['touchstart', 'touchend', 'pointerdown', 'click', 'keydown'] as const;
    const onGesture = (e: Event) => { if (e.target instanceof Element && e.target.closest('.bl-video-toggle')) return; kick(); if (!v.paused) events.forEach(e => document.removeEventListener(e, onGesture, true)); };
    const onVisible = () => { if (document.visibilityState === 'visible') kick(); };
    v.play().then(() => setPlaying(true)).catch(() => { setPlaying(false); events.forEach(e => document.addEventListener(e, onGesture, { capture: true, passive: true })); });
    document.addEventListener('visibilitychange', onVisible);
    const pause=()=>{v.dataset.userPaused='1';v.pause();setPlaying(false);};document.addEventListener('blade-reader-open',pause);
    return()=>{document.removeEventListener('blade-reader-open',pause);document.removeEventListener('visibilitychange',onVisible);events.forEach(e=>document.removeEventListener(e,onGesture,true));};
  }, []);
  const toggle = () => { const v = ref.current; if (!v) return; if (v.paused) { delete v.dataset.userPaused; v.play().then(() => setPlaying(true)).catch(() => {}); } else { v.dataset.userPaused = '1'; v.pause(); setPlaying(false); } };
  return <div className="bl-video">
    <video ref={ref} src="/blade/hero.mp4" poster="/blade/hero-poster.jpg" muted loop playsInline preload="metadata" aria-label="Vidéo de présentation : coiffures réalisées" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    <BladeButton type="button" className="bl-video-toggle" onClick={toggle} aria-label={playing ? t('pause') : t('play')}>{playing ? <Pause size={16} /> : <Play size={16} />}</BladeButton>
  </div>;
}

const HERO = {
  fr: { eyebrow: 'Nouveau en Île-de-France', who: 'Barbers · coiffeuses · lockticiens · wigs', avg: 'note moyenne', verified: 'Pros vérifiés', live: 'Trajet suivi en direct', look: 'Look du jour', arrive: 'Ton pro arrive', inMin: 'dans 12 min' },
  en: { eyebrow: 'New in Île-de-France', who: 'Barbers · hairstylists · locticians · wigs', avg: 'average rating', verified: 'Verified pros', live: 'Live trip tracking', look: 'Look of the day', arrive: 'Your pro arrives', inMin: 'in 12 min' },
  es: { eyebrow: 'Nuevo en Île-de-France', who: 'Barberos · peluqueras · locticians · pelucas', avg: 'nota media', verified: 'Profesionales verificados', live: 'Trayecto en directo', look: 'Look del día', arrive: 'Tu profesional llega', inMin: 'en 12 min' },
} as const;

function HeroStars({ value }: { value: number }) {
  return <span className="bl2-stars" aria-hidden="true">{[1, 2, 3, 4, 5].map(i => <Star key={i} size={14} className={i <= Math.round(value) ? 'on' : ''} />)}</span>;
}

/** Visuel du hero : vidéo encadrée, carte en arrière-plan et petites cartes flottantes. */
function HeroVisual() {
  return <div className="bl2-visual">
    <span className="bl2-visual-back" aria-hidden="true" />
    <HeroVideo />
  </div>;
}

export function Landing() {
  const {t}=useBladePreferences();const {session,isPro:isAdmin}=useSession();useHashScroll();useScrollReveal();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'chez' | 'pres'>('chez');
  const [city, setCity] = useState('');
  const { language } = useBladePreferences();
  const hero = HERO[language as keyof typeof HERO] ?? HERO.fr;
  const { data: reviews } = useReviews();
  const rated = (reviews ?? []).filter(r => r.rating > 0);
  const avg = rated.length ? rated.reduce((s, r) => s + r.rating, 0) / rated.length : null;
  const go = (e?: React.FormEvent) => { e?.preventDefault(); const p = new URLSearchParams({ mode: mode === 'chez' ? 'Chez vous' : 'Près de vous' }); if (city.trim()) p.set('q', city.trim()); navigate(`/blade/client?${p}`); };
  return <div className="bl-landing bl2 blade-app">
    <BladeIntro/>
    <a href="#bl-main" className="blade-skip">Aller au contenu</a>
    <SiteNav/>
    <main id="bl-main" className="bl2-main">
      <section className="bl2-hero">
        <div className="bl2-hero-text">
          <h1>{t('slogan1')}<br /><span className="bl2-accent">{t('slogan2')}</span></h1>
          <p className="bl2-lead">{t('lead')}</p>
          <form className="bl2-search" onSubmit={go}>
            <div className="bl2-modes" role="radiogroup" aria-label="Lieu de prestation">
              <BladeButton type="button" role="radio" aria-checked={mode === 'chez'} className={`bl2-mode ${mode === 'chez' ? 'active' : ''}`} onClick={() => setMode('chez')}><Home size={26} aria-hidden="true" /><span>{t('home')}</span>{mode === 'chez' && <i className="bl2-check"><Check size={16} /></i>}</BladeButton>
              <BladeButton type="button" role="radio" aria-checked={mode === 'pres'} className={`bl2-mode ${mode === 'pres' ? 'active' : ''}`} onClick={() => setMode('pres')}><MapPin size={26} aria-hidden="true" /><span>{t('near')}</span>{mode === 'pres' && <i className="bl2-check"><Check size={16} /></i>}</BladeButton>
            </div>
            <div className="bl2-row">
              <label className="bl2-input"><MapPin size={22} aria-hidden="true" /><span className="sr-only">{t('city')}</span><input value={city} onChange={e => setCity(e.target.value)} placeholder={t('city')} /></label>
              <BladeButton type="submit" variant="default" className="bl2-submit">{t('find')} <ArrowRight size={20} aria-hidden="true" /></BladeButton>
            </div>
          </form>
          <ul className="bl2-trust">
            {avg !== null && <li><strong>{avg.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</strong><HeroStars value={avg} /><span>{hero.avg}</span></li>}
            <li><BadgeCheck size={17} aria-hidden="true" />{hero.verified}</li>
            <li><Car size={17} aria-hidden="true" />{hero.live}</li>
          </ul>
        </div>
        <HeroVisual />
      </section>
      <HowItWorks/>
      <IdfBand/>
      <TripShowcase/>
      <ReviewsBand/>
      <ProBand/>
      <Faq/>
    </main>
    <SiteFooter/>
  </div>;
}

// Retour après connexion : seules ces adresses fixes sont acceptées (jamais de redirection vers une adresse libre).
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SAFE_NEXT = new RegExp(`^/blade/client/reserver[?]pro=${UUID}(&prestation=${UUID})?$`, 'i');
export function safeNext(v: string | null) { return v && (v === '/blade/devenir-pro' || SAFE_NEXT.test(v)) ? v : null; }

export function DemoLogin() {
  const [params] = useSearchParams();
  const pro = params.get('espace') === 'pro';
  const signup = params.get('mode') === 'inscription';
  const next = safeNext(params.get('next'));
  const target = pro ? '/blade/pro' : (next && next !== '/blade/devenir-pro' ? next : '/blade/client');
  const nextQs = next ? `&next=${encodeURIComponent(next)}` : '';
  const navigate = useNavigate();
  const { session, isPro, wantsPro, ready } = useSession();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  // Un compte = un espace : chacun arrive dans le sien, quelle que soit la page de connexion utilisée.
  // Seul un client qui crée un compte depuis la connexion pro part vers « Devenir prestataire ».
  useEffect(() => {
    if (!ready || !session) return;
    // « next » n'est suivi que pour cette seule valeur fixe (jamais de redirection vers une adresse libre).
    const becomePro = wantsPro || (pro && (signup || next === '/blade/devenir-pro'));
    navigate(isPro ? '/blade/pro' : becomePro ? '/blade/devenir-pro' : target, { replace: true });
  }, [ready, session, isPro, wantsPro, pro, signup, next, target, navigate]);
  const title = signup ? (pro ? 'Créer un compte professionnel' : 'Créer un compte') : (pro ? 'Connexion professionnelle' : 'Connexion client');
  const google = async () => { setBusy(true); setMsg(''); if (pro && signup) markProIntent(); const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${window.location.origin}/blade/connexion?espace=${pro ? 'pro' : 'client'}${signup ? '&mode=inscription' : ''}${nextQs}` } }); if (error) { clearProIntent(); setMsg(error.message); setBusy(false); } };
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setMsg('');
    // Inscription par e-mail : l'intention pro voyage dans les métadonnées du compte (aucun drapeau sur l'appareil).
    const { data, error } = signup ? await supabase.auth.signUp({ email, password, options: { ...(pro ? { data: { blade_space: 'pro' } } : {}), emailRedirectTo: pro ? `${window.location.origin}/blade/connexion?espace=pro&mode=inscription` : `${window.location.origin}${target}` } }) : await supabase.auth.signInWithPassword({ email, password });
    setBusy(false); if (error) setMsg(error.message); else if (signup && !data.session) setMsg('Vérifiez vos e-mails pour confirmer votre compte.'); };
  return <div className="bl-landing blade-app">
    <header className="bl-header"><Link to="/blade" className="bl-logo" aria-label="BLADE Hairstyle — accueil"><span className="blade-lockup"><img src="/blade/logo-black.png" alt="BLADE" width="1920" height="402" /><span className="blade-hairstyle" aria-hidden="true">Hairstyle</span><span className="blade-tagline" aria-hidden="true">For men &amp; women</span></span></Link></header>
    <main className="bl-main bl-demo">
      <article className={`bl-card ${pro ? 'bl-card-dark' : ''}`}>
        <h1>{title}</h1>
        <p>Mêmes comptes que LCS Barber.</p>
        <button type="button" className="bl-btn bl-btn-outline" onClick={google} disabled={busy}><GoogleMark />Continuer avec Google</button>
        <form className="bl-demo-form" onSubmit={submit}>
          <label>E-mail<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>
          <label>Mot de passe<input type="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={6} value={password} onChange={e => setPassword(e.target.value)} /></label>
          <button type="submit" className={`bl-btn ${pro ? 'bl-btn-light' : 'bl-btn-dark'}`} disabled={busy}>{busy ? 'Patientez…' : signup ? 'Créer mon compte' : 'Se connecter'}</button>
        </form>
        {msg && <p role="alert">{msg}</p>}
        {!signup && <a href="/mot-de-passe-oublie" className="bl-link">Mot de passe oublié ?</a>}
        <Link to={`/blade/connexion?espace=${pro ? 'pro' : 'client'}${signup ? '' : '&mode=inscription'}${nextQs}`} className="bl-link">{signup ? 'J’ai déjà un compte' : 'Créer un compte'}</Link>
        <Link to="/blade" className="bl-link">Retour à l’accueil</Link>
      </article>
    </main>
  </div>;
}
