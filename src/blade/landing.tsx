import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { clearProIntent, markProIntent, useReviews, useSession } from './data';
import { ArrowRight, Pause, Play, MapPin, Star, BadgeCheck, Car, CalendarCheck } from 'lucide-react';
import { HowItWorks, WhyBlade, TripShowcase, IdfBand, ProBand, Faq, useScrollReveal } from './landing-sections';
import { RelookStage } from './relook-stage';
import { BladeIntro } from './intro';
import { ReviewsBand } from './reviews-band';
import { useBladePreferences, useReducedMotion } from './preferences';
import { PublicHeader, SiteNav, SiteFooter, useHashScroll } from './site-nav';

function GoogleMark() {
  return <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>;
}

const HERO = {
  fr: {
    included: 'Compris', benefits: ['Pros vérifiés', 'Prix avant réservation', 'Trajet suivi en direct'],
    avg: 'note moyenne', find: 'Trouver un pro', note: 'Le look du jour', carousel: 'Présentation',
    labels: ['Trouver', 'Réserver', 'Suivre'],
    booking: ['Chez toi.', 'Ou sur place.', 'Choisis ton pro, ton créneau et le lieu de ton rendez-vous.'],
    trip: ['Ton pro.', 'En direct.', 'Suis le trajet estimé de ton coiffeur et son heure d’arrivée.'],
  },
  en: {
    included: 'Included', benefits: ['Verified pros', 'Upfront pricing', 'Live trip tracking'],
    avg: 'average rating', find: 'Find a pro', note: 'Look of the day', carousel: 'Introduction',
    labels: ['Find', 'Book', 'Track'],
    booking: ['At home.', 'Or on site.', 'Choose your stylist, appointment time and location.'],
    trip: ['Your pro.', 'Live.', 'Follow your stylist’s estimated trip and arrival time.'],
  },
  es: {
    included: 'Incluido', benefits: ['Profesionales verificados', 'Precio antes de reservar', 'Trayecto en directo'],
    avg: 'nota media', find: 'Buscar un pro', note: 'Look del día', carousel: 'Presentación',
    labels: ['Buscar', 'Reservar', 'Seguir'],
    booking: ['En casa.', 'O en el salón.', 'Elige a tu profesional, la hora y el lugar de tu cita.'],
    trip: ['Tu estilista.', 'En directo.', 'Sigue el trayecto estimado de tu estilista y su hora de llegada.'],
  },
};

function HeroStars({ value }: { value: number }) {
  return <span className="bl2-stars" aria-hidden="true">{[1, 2, 3, 4, 5].map(i => <Star key={i} size={14} className={i <= Math.round(value) ? 'on' : ''} />)}</span>;
}

function Hero() {
  const { t, language } = useBladePreferences();
  const hero = HERO[language];
  const navigate = useNavigate();
  const [city, setCity] = useState('');
  const [slide, setSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    if (section.current) observer.observe(section.current);
    return () => observer.disconnect();
  }, []);
  const auto = !paused && !reduced && visible;
  const [title, accent, lead] = [[t('slogan1'), t('slogan2'), t('lead')], hero.booking, hero.trip][slide];
  const { data: reviews } = useReviews();
  const rated = (reviews ?? []).filter(r => r.rating > 0);
  const avg = rated.length ? rated.reduce((s, r) => s + r.rating, 0) / rated.length : null;
  const go = (e?: React.FormEvent) => { e?.preventDefault(); const p = new URLSearchParams(); if (city.trim()) p.set('q', city.trim()); navigate(`/blade/client?${p}`); };
  return <section className="rl-hero" ref={section} aria-label={hero.carousel}>
    <RelookStage reduced={reduced} note={hero.note}/>
    <div className="rl-copy">
      <div key={slide} className="rl-slide" aria-live={auto ? 'off' : 'polite'}>
        <p className="rl-label">0{slide + 1}<i/>{hero.labels[slide]}</p>
        <h1>{title} <em>{accent}</em></h1>
        <p className="rl-lead">{lead}</p>
      </div>
      <form className="rl-search" onSubmit={go}>
        <label><MapPin size={17} aria-hidden="true" />
          <input value={city} onChange={e => setCity(e.target.value)} aria-label={t('city')} placeholder={t('city')} />
        </label>
        <button type="submit">{hero.find} <span><ArrowRight size={17} aria-hidden="true" /></span></button>
      </form>
      <small>{t('public')}</small>
    </div>
    <aside className="rl-included">
      <p className="rl-label">{hero.included}<i/></p>
      <ul>{[BadgeCheck, CalendarCheck, Car].map((Icon, i) =>
        <li key={i}><Icon size={18} aria-hidden="true"/>{hero.benefits[i]}</li>)}</ul>
      {avg !== null && <div className="rl-rating"><strong>{avg.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</strong><HeroStars value={avg} /><span>{hero.avg}</span></div>}
    </aside>
    <div className="rl-pages" role="group" aria-label={hero.carousel}>
      {hero.labels.map((label, i) => <button type="button" key={i} aria-label={`0${i + 1} — ${label}`}
        aria-current={slide === i ? 'step' : undefined} onClick={() => setSlide(i)}>
        0{i + 1}<span>{i === slide && <i style={{ animationPlayState: auto ? 'running' : 'paused' }}
          onAnimationEnd={() => setSlide((i + 1) % hero.labels.length)} />}</span>
      </button>)}
      {!reduced && <button type="button" aria-label={paused ? t('play') : t('pause')} onClick={() => setPaused(!paused)}>
        {paused ? <Play size={14}/> : <Pause size={14}/>}
      </button>}
    </div>
  </section>;
}

export function Landing() {
  useHashScroll();
  useScrollReveal();
  return <div className="bl-landing bl2 blade-app rl-home">
    <BladeIntro/>
    <a href="#bl-main" className="blade-skip">Aller au contenu</a>
    <SiteNav/>
    <main id="bl-main" className="bl2-main">
      <Hero/>
      <HowItWorks/>
      <IdfBand/>
      <TripShowcase/>
      <ReviewsBand/>
      <WhyBlade/>
      <ProBand/>
      <Faq/>
    </main>
    <SiteFooter/>
  </div>;
}

// Retour après connexion : seules ces adresses fixes sont acceptées (jamais de redirection vers une adresse libre).
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SAFE_NEXT = new RegExp(`^/blade/(?:videos(?:[?]v=[a-z0-9._~%-]{1,1500})?|pro/emails|client/(?:reserver[?]pro=${UUID}(?:&prestation=${UUID})?(?:&lieu=(?:deplacement|domicile))?|demande/${UUID}))$`, 'i');
export function safeNext(v: string | null) { return v && (v === '/blade/devenir-pro' || SAFE_NEXT.test(v)) ? v : null; }

export function DemoLogin() {
  const [params] = useSearchParams();
  const pro = params.get('espace') === 'pro';
  const signup = params.get('mode') === 'inscription';
  const next = safeNext(params.get('next'));
  const target = pro ? '/blade/pro' : (next && next !== '/blade/devenir-pro' ? next : '/blade/client');
  const nextQs = next ? `&next=${encodeURIComponent(next)}` : '';
  const navigate = useNavigate();
  const account = useSession();
  const { session, isPro, wantsPro, ready } = account;
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  // Un compte = un espace : chacun arrive dans le sien, quelle que soit la page de connexion utilisée.
  // Seul un client qui crée un compte depuis la connexion pro part vers « Devenir prestataire ».
  useEffect(() => {
    if (!ready || !session) return;
    // « next » n'est suivi que pour cette seule valeur fixe (jamais de redirection vers une adresse libre).
    const becomePro = wantsPro || (pro && (signup || next === '/blade/devenir-pro'));
    navigate(next?.startsWith('/blade/videos') || (isPro && next === '/blade/pro/emails') ? next : isPro ? '/blade/pro' : becomePro ? '/blade/devenir-pro' : target, { replace: true });
  }, [ready, session, isPro, wantsPro, pro, signup, next, target, navigate]);
  const title = signup ? (pro ? 'Créer un compte professionnel' : 'Créer un compte') : (pro ? 'Connexion professionnelle' : 'Connexion client');
  const google = async () => { setBusy(true); setMsg(''); if (pro && signup) markProIntent(); const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${window.location.origin}/blade/connexion?espace=${pro ? 'pro' : 'client'}${signup ? '&mode=inscription' : ''}${nextQs}` } }); if (error) { clearProIntent(); setMsg(error.message); setBusy(false); } };
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setMsg('');
    // Inscription par e-mail : l'intention pro voyage dans les métadonnées du compte (aucun drapeau sur l'appareil).
    const { data, error } = signup ? await supabase.auth.signUp({ email, password, options: { ...(pro ? { data: { blade_space: 'pro' } } : {}), emailRedirectTo: pro ? `${window.location.origin}/blade/connexion?espace=pro&mode=inscription` : `${window.location.origin}${target}` } }) : await supabase.auth.signInWithPassword({ email, password });
    setBusy(false); if (error) setMsg(error.message); else if (signup && !data.session) setMsg('Vérifie tes e-mails pour confirmer ton compte.'); };
  return <div className="bl-landing blade-app bl2 rl-account">
    <PublicHeader account={account}/>
    <main className="bl-main bl-demo">
      <article className={`bl-card ${pro ? 'bl-card-dark' : ''}`}>
        <h1>{title}</h1>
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
