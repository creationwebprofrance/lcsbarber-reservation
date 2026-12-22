// Sections de la page d'accueil BLADE : étapes, trajet estimé, Île-de-France, barbers, FAQ, appel final.
import { HandNote } from './relook-stage';
import { videoUrl } from './video-model';
import { GalleryMedia } from './gallery-media';
import { MUSIC_LIBRARY } from './music-library';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useMediaUrls } from './customization-data';
import { Link } from 'react-router-dom';
import { ArrowRight, BadgeCheck, CalendarCheck, Calculator, Car, ChevronDown, Clapperboard, Gift, Play, X } from 'lucide-react';
import { useBladePreferences, type Language } from './preferences';
import { Carousel } from './carousel';
import { MediaSocial } from './media-social';
import { cleanLogoStyle, logoStyleVars, type LogoStyle } from './customization-model';

const IdfMap = lazy(() => import('./idf-map'));
const TripPreview = lazy(() => import('./trip').then(m => ({ default: m.TripPreview })));

const L = <T,>(language: Language, m: Record<Language, T>) => m[language] ?? m.fr;

/** Fait apparaître en fondu les éléments .bl-reveal quand ils entrent à l'écran. */
/** Flèche qui sort à droite et revient par la gauche au survol du bouton. */
function ShiftArrow() {
  return <span className="bl-shift" aria-hidden="true"><ArrowRight size={18} className="bl-shift-a" /><ArrowRight size={18} className="bl-shift-b" /></span>;
}

export function useScrollReveal() {
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>('.bl-reveal:not(.is-in)')];
    if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { els.forEach(e => e.classList.add('is-in')); return; }
    const io = new IntersectionObserver(entries => entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    els.forEach(e => io.observe(e));
    return () => io.disconnect();
  });
}

/* ---------- Vitrine des prestataires + comment ça marche ---------- */
export type ShowItem = { gallery_media?: import('./media-settings').GalleryMedia; provider_id: string; name: string; path: string; kind: 'image' | 'video'; logo_path?: string | null; logo_style?: LogoStyle | null };
const db = supabase as unknown as SupabaseClient;

/** Photos et vidéos publiées par les prestataires, avec leur nom ; « contenu bientôt » sinon. */
/** Logo rond du pro (même rendu que son profil, sans charger la page de profil). */
export function ShowLogo({ url, name, logoStyle }: { url?: string; name: string; logoStyle?: LogoStyle | null }) {
  const bg = url ? cleanLogoStyle(logoStyle).bg : null;
  return <span className={`blade-brand-logo ${bg ? 'has-bg' : ''}`} style={url ? logoStyleVars(logoStyle) as React.CSSProperties : undefined} aria-hidden="true">{url ? <img src={url} alt="" draggable={false} /> : name.trim().slice(0, 1).toUpperCase() || 'B'}</span>;
}

/** Vidéo d'un pro en plein écran, avec le son, son logo en haut à gauche et l'accès à son profil. */
function VideoViewer({ item, url, logoUrl, see, onClose }: { item: ShowItem; url: string; logoUrl?: string; see: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null); const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const d = ref.current; if (!d) return;
    // Échap ferme la fenêtre native : on prévient React pour couper la vidéo et rendre le défilement.
    const closed = () => closeRef.current(); d.addEventListener('close', closed); if (!d.open) d.showModal();
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { d.removeEventListener('close', closed); document.body.style.overflow = prev; };
  }, []);
  return <dialog ref={ref} className="bl-viewer" aria-label={`Réalisation de ${item.name}`} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="bl-viewer-frame">
      <GalleryMedia path={item.path} url={url} label={`Réalisation de ${item.name}`} settings={item.gallery_media?.[item.path]} viewer/>
      <span className="bl-viewer-brand"><ShowLogo url={logoUrl} name={item.name} logoStyle={item.logo_style} /><strong>{item.name}</strong></span>
      <button type="button" className="bl-viewer-close" onClick={onClose} aria-label="Fermer"><X size={22} aria-hidden="true" /></button>
      <MediaSocial providerId={item.provider_id} path={item.path} />
      <Link to={`/blade/profil/${item.provider_id}`} className="bl-viewer-profile" onClick={onClose}>{see} <ArrowRight size={16} aria-hidden="true" /></Link>
    </div>
  </dialog>;
}

function ProShowcase({ label, soon, soonText, see }: { label: string; soon: string; soonText: string; see: string }) {
  const [items, setItems] = useState<ShowItem[] | null>(null);
  const [open, setOpen] = useState<ShowItem | null>(null);
  useEffect(() => { db.rpc('blade_public_showcase').then(({ data }) => setItems((data as ShowItem[] | null) ?? []), () => setItems([])); }, []);
  const urls = useMediaUrls((items ?? []).flatMap(i => [i.path, i.logo_path]));
  const ready = (items ?? []).filter(i => urls[i.path]);
  const { language } = useBladePreferences();
  const [eyebrow, title, accent, note] = {
    fr: ['Réalisations', 'Ils sont déjà', 'en ligne', 'Le travail de nos pros'],
    en: ['Showcase', 'Already', 'online', 'Our pros’ work'],
    es: ['Trabajos', 'Ya están', 'en línea', 'El trabajo de nuestros pros'],
  }[language];
  const heading = <header className="rl-gallery-title bl-reveal">
    <div><p className="rl-label"><i/>{eyebrow}</p><h2 id="bl-how-title">{title} <em>{accent}</em></h2></div>
    <HandNote text={note}/>
    <span className="rl-count" aria-label={eyebrow}>[ {String(ready.length).padStart(2, '0')} ]</span>
  </header>;
  if (items === null) return <>{heading}<div className="bl-show-skeleton" aria-hidden="true" /></>;
  const soonCard = (k: string) => <li key={k}><div className="bl-show-card is-soon"><Clapperboard size={30} aria-hidden="true" /><strong>{soon}</strong><span>{soonText}</span></div></li>;
  if (!ready.length) return <>{heading}<div className="bl-show-empty"><Clapperboard size={34} aria-hidden="true" /><strong>{soon}</strong><span>{soonText}</span></div></>;
  return <>{heading}<Carousel label={label} className="bl-show">
    {ready.map(i => { const inside = <>
        <GalleryMedia path={i.path} url={urls[i.path]} label={`Réalisation de ${i.name}`} settings={i.gallery_media?.[i.path]} poster={i.logo_path ? urls[i.logo_path] : undefined} thumbnail/>
        {i.kind === 'video' && <span className="bl-show-badge"><Play size={12} aria-hidden="true" />Vidéo</span>}
        <span className="bl-show-brand"><ShowLogo url={i.logo_path ? urls[i.logo_path] : undefined} name={i.name} logoStyle={i.logo_style} /><strong>{i.name}</strong></span>
        <span className="bl-show-meta"><em>{see} <ArrowRight size={14} aria-hidden="true" /></em></span>
      </>;
      return <li key={i.path}>{i.kind === 'video'
        ? <Link className="bl-show-card" to={videoUrl(i.path)}>{inside}</Link>
        : MUSIC_LIBRARY.some(t => t.id === i.gallery_media?.[i.path]?.music)
        ? <button type="button" className="bl-show-card" onClick={() => setOpen(i)} aria-label={`Ouvrir la réalisation de ${i.name}`}>{inside}</button>
        : <Link to={`/blade/profil/${i.provider_id}`} className="bl-show-card">{inside}</Link>}</li>; })}
    {ready.length < 4 && Array.from({ length: 4 - ready.length }, (_, k) => soonCard(`soon-${k}`))}
  </Carousel>{open && urls[open.path] && <VideoViewer item={open} url={urls[open.path]} logoUrl={open.logo_path ? urls[open.logo_path] : undefined} see={see} onClose={() => setOpen(null)} />}</>;
}

export function HowItWorks() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: { eyebrow: 'Le travail de nos pros', title: 'Toute la coiffure, chez toi ou près de toi', soon: 'Le contenu arrive bientôt !', soonText: 'Les photos et vidéos de nos pros de la coiffure arrivent très vite.', see: 'Voir le profil', becomePro: 'Tu es coiffeur ? Deviens pro sur BLADE', stepsTitle: 'Ta coupe en trois étapes', steps: [['Cherche', 'Ta ville, à domicile ou près de toi.'], ['Choisis', 'Profils, avis et prix affichés.'], ['Ton pro arrive', 'Suis son trajet jusqu’à ta porte.']] },
    en: { eyebrow: 'Our pros’ work', title: 'Every hair service, at home or nearby', soon: 'Content coming soon!', soonText: 'Photos and videos from our hair pros are on their way.', see: 'See profile', becomePro: 'Hairstylist? Join BLADE as a pro', stepsTitle: 'Your haircut in three steps', steps: [['Search', 'Your city, at home or nearby.'], ['Choose', 'Profiles, reviews and prices shown.'], ['Your pro arrives', 'Follow their trip to your door.']] },
    es: { eyebrow: 'El trabajo de nuestros pros', title: 'Toda la peluquería, en casa o cerca', soon: '¡El contenido llega pronto!', soonText: 'Las fotos y vídeos de nuestros profesionales llegan muy pronto.', see: 'Ver perfil', becomePro: '¿Peluquero? Únete a BLADE como pro', stepsTitle: 'Tu corte en tres pasos', steps: [['Busca', 'Tu ciudad, a domicilio o cerca.'], ['Elige', 'Perfiles, opiniones y precios.'], ['Tu profesional llega', 'Sigue su trayecto hasta tu puerta.']] },
  });
  return <section id="blade-gallery" className="bl-section bl-how" aria-labelledby="bl-how-title">
    <div className="rl-gallery-inner">
      <ProShowcase label={c.eyebrow} soon={c.soon} soonText={c.soonText} see={c.see} />
      <Link to="/blade/tarifs" className="bl3-btn bl3-btn-solid bl-become-pro">{c.becomePro} <ArrowRight size={16} aria-hidden="true" /></Link>
    </div>
  </section>;
}

/* ---------- Trajet estimé (atout unique) ---------- */
export function TripShowcase() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: { eyebrow: 'Exclusif BLADE', title: 'Suis ton coiffeur jusqu’à ta porte', text: 'Barber, coiffeuse, lockticien… dès qu’il part, tu vois son trajet estimé, l’heure d’arrivée et les éventuels retards. Plus besoin d’appeler pour savoir où il en est.', points: ['Heure d’arrivée estimée', 'Retards signalés en direct', 'Ta vie privée et la sienne respectées'], cta: 'Simuler avec mon adresse', eta: 'Arrivée vers', live: 'Position estimée', min: 'min' },
    en: { eyebrow: 'Only on BLADE', title: 'Follow your hairstylist to your door', text: 'As soon as they leave, you see their estimated trip, arrival time and any delays. No need to call.', points: ['Estimated arrival time', 'Delays shared live', 'Privacy respected on both sides'], cta: 'Try it with my address', eta: 'Arriving around', live: 'Estimated position', min: 'min' },
    es: { eyebrow: 'Exclusivo BLADE', title: 'Sigue a tu peluquero hasta tu puerta', text: 'En cuanto sale, ves su trayecto estimado, la hora de llegada y los retrasos. Sin llamadas.', points: ['Hora de llegada estimada', 'Retrasos avisados en directo', 'Privacidad respetada'], cta: 'Simular con mi dirección', eta: 'Llegada hacia', live: 'Posición estimada', min: 'min' },
  });
  return <section className="bl-section bl-trip" aria-labelledby="bl-trip-title">
    <div className="bl-trip-text bl-reveal">
      <p className="bl-eyebrow">{c.eyebrow}</p>
      <h2 id="bl-trip-title">{c.title}</h2>
      <p>{c.text}</p>
      <ul>{c.points.map(p => <li key={p}><BadgeCheck size={18} aria-hidden="true" />{p}</li>)}</ul>
      <Link to="/blade/trajet/demo" className="bl-shift-btn bl3-btn bl3-btn-solid">{c.cta} <ShiftArrow /></Link>
    </div>
    <div className="bl-trip-visual bl-reveal" aria-hidden="true">
      <div className="bl-phone">
        <span className="bl-phone-notch" />
        <Suspense fallback={<div className="bl-phone-screen"><div className="bl-phone-map" /></div>}>
          <TripPreview live={c.live} eta={c.eta} />
        </Suspense>
      </div>
    </div>
  </section>;
}

/* ---------- Île-de-France ---------- */
export function IdfBand() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: { eyebrow: 'Île-de-France', title: 'Disponible dans toute l’Île-de-France', text: 'BLADE se lance en Île-de-France : de nouveaux pros de la coiffure rejoignent la plateforme chaque semaine.', cta: 'Explorer autour de moi', pts: [['8', 'départements couverts'], ['À domicile', 'ou en salon'], ['Chaque semaine', 'de nouveaux pros']] },
    en: { eyebrow: 'Île-de-France', title: 'Available across Île-de-France', text: 'BLADE is launching in Île-de-France: new hair professionals join every week.', cta: 'Explore near me', pts: [['8', 'departments covered'], ['At home', 'or in a salon'], ['Every week', 'new pros join']] },
    es: { eyebrow: 'Île-de-France', title: 'Disponible en toda Île-de-France', text: 'BLADE se lanza en Île-de-France: cada semana se unen nuevos profesionales.', cta: 'Explorar cerca de mí', pts: [['8', 'departamentos'], ['A domicilio', 'o en salón'], ['Cada semana', 'nuevos profesionales']] },
  });
  return <section className="bl-section bl-idf bl-reveal" aria-labelledby="bl-idf-title">
    <div className="bl-idf-text">
      <h2 id="bl-idf-title">{c.title}</h2>
      <Link to="/blade/client" className="bl-shift-btn bl3-btn bl3-btn-solid">{c.cta} <ShiftArrow /></Link>
    </div>
    <div className="bl-idf-map" aria-hidden="true">
      <Suspense fallback={<div className="bl-idf-leaflet" />}><IdfMap /></Suspense>
    </div>
  </section>;
}

export function WhyBlade() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: {
      title: 'Pourquoi', cta: 'Devenir pro',
      intro: "Pendant deux ans, j'ai coiffé à domicile, surtout en Île-de-France, mais aussi à Toulouse, à Bordeaux et ailleurs en France. Aujourd'hui, j'ai des clients un peu partout. J'ai créé BLADE pour qu'ils trouvent des coiffeurs de qualité près de chez eux.",
      points: [
        "C'est un système de rendez-vous fait par un coiffeur, pour les coiffeurs. Tu as ta page pro avec tes réalisations, et tes clients réservent en ligne, chez eux ou chez toi.",
        "Pour les déplacements, c'est toi qui fixes tes tarifs : frais selon le temps de trajet, suppléments tôt le matin, le soir, le dimanche ou le jour même. Le client voit le prix exact avant de réserver et suit ton trajet en direct.",
        "Tu gères ton agenda et ta fidélité au même endroit. Tu peux aussi partager des clients avec d'autres coiffeurs, mettre en avant tes promos et tes événements, et bientôt vendre tes produits dans ta boutique en ligne. Gratuit pour commencer.",
      ],
    },
    en: {
      title: 'Why', cta: 'Become a pro',
      intro: 'For two years I made home visits, mainly in Île-de-France but also in Toulouse, Bordeaux and elsewhere in France. Today I have clients all over the country. I created BLADE to help them find great hairstylists close to home.',
      points: [
        'A booking system built by a hairstylist for hairstylists. Showcase your work on your own professional page and let clients book online, at their place or yours.',
        'You set travel fees based on journey time and extras for early mornings, evenings, Sundays or same-day bookings. Clients see the exact price before booking and can follow your trip live.',
        'Manage your calendar and loyalty programme in one place. You can also share clients with other stylists, promote offers and events, and soon sell products in your online shop. Free to start.',
      ],
    },
    es: {
      title: '¿Por qué', cta: 'Hazte pro',
      intro: 'Durante dos años trabajé a domicilio, sobre todo en Île-de-France, pero también en Toulouse, Burdeos y otras partes de Francia. Hoy tengo clientes por todo el país. Creé BLADE para que encuentren buenos profesionales cerca de casa.',
      points: [
        'Un sistema de citas creado por un peluquero para peluqueros. Muestra tus trabajos en tu página profesional y deja que tus clientes reserven en línea, en su casa o en la tuya.',
        'Tú fijas las tarifas según el tiempo de viaje y los suplementos por citas a primera hora, por la noche, los domingos o el mismo día. El cliente ve el precio exacto antes de reservar y sigue tu trayecto en directo.',
        'Gestiona la agenda y la fidelización en un solo lugar. También puedes compartir clientes con otros profesionales, promocionar ofertas y eventos y, pronto, vender productos en tu tienda en línea. Empieza gratis.',
      ],
    },
  });
  return <section className="bl-section rl-why" aria-labelledby="rl-why-title">
    <div className="bl-reveal">
      <h2 id="rl-why-title">{c.title} <em>BLADE{language === 'fr' ? ' ?' : '?'}</em></h2>
      <p>{c.intro}</p>
      <Link to="/blade/devenir-pro" className="bl3-btn bl3-btn-solid">{c.cta} <ArrowRight size={18} aria-hidden="true"/></Link>
    </div>
    <ol>{c.points.map((text, i) => <li className="bl-reveal" key={i}>
      <span className="rl-label">0{i + 1}<i/></span><p>{text}</p>
    </li>)}</ol>
  </section>;
}

/* ---------- Bandeau barbers ---------- */
export function ProBand() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: { eyebrow: 'Pour les pros de la coiffure', title: 'Barber, coiffeur·se, lockticien·ne ? Rejoins BLADE', text: 'Reçois des réservations près de chez toi et garde 100 % de tes prestations.', points: [['Aucune commission', 'Tes acomptes arrivent sur ton propre lien.'], ['Fidélité incluse', 'Carte de fidélité, compatible NFC, dès le plan Pro.'], ['Trajet estimé', 'Tes clients te suivent jusqu’à leur porte (Premium).']], cta: 'Voir les offres', calc: 'Calculer mes revenus' },
    en: { eyebrow: 'For hair professionals', title: 'Barber, hairstylist, loctician? Join BLADE', text: 'Get bookings near you and keep 100% of your earnings.', points: [['No commission', 'Deposits go to your own link.'], ['Loyalty included', 'NFC-ready loyalty card from the Pro plan.'], ['Estimated trip', 'Clients follow you to their door (Premium).']], cta: 'See plans', calc: 'Estimate my income' },
    es: { eyebrow: 'Para profesionales del cabello', title: '¿Barbero, peluquero, loctician? Únete a BLADE', text: 'Recibe reservas cerca de ti y quédate con el 100 % de tus servicios.', points: [['Sin comisión', 'Los anticipos llegan a tu propio enlace.'], ['Fidelidad incluida', 'Tarjeta de fidelidad compatible NFC desde Pro.'], ['Trayecto estimado', 'Tus clientes te siguen hasta su puerta (Premium).']], cta: 'Ver planes', calc: 'Calcular mis ingresos' },
  });
  const icons = [Gift, Car];
  return <section className="bl-section bl-pro bl-reveal" aria-labelledby="bl-pro-title">
    <div className="bl-pro-intro"><h2 id="bl-pro-title">{c.title}</h2><p>{c.text}</p>
      <div className="bl-pro-actions"><Link to="/blade/tarifs" className="bl3-btn bl3-btn-light">{c.cta} <ArrowRight size={18} aria-hidden="true" /></Link><Link to="/blade/outils/calculateur-barber" className="bl3-btn bl3-btn-line"><Calculator size={18} aria-hidden="true" />{c.calc}</Link></div>
    </div>
    <ul className="bl-pro-points">{c.points.slice(1).map(([t, d], i) => { const Icon = icons[i]; return <li key={t}><Icon size={22} aria-hidden="true" /><div><strong>{t}</strong><span>{d}</span></div></li>; })}</ul>
  </section>;
}

/* ---------- FAQ (avec données structurées pour Google) ---------- */
export function Faq() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: { eyebrow: 'Questions fréquentes', title: 'Tu te poses une question ?', items: [
      ['Combien coûte une prestation sur BLADE ?', 'Chaque professionnel fixe ses prix, affichés avant de réserver. Pour une prestation à domicile, les frais de déplacement sont indiqués à l’avance.'],
      ['Le professionnel vient-il avec son matériel ?', 'Oui. Pour une prestation à domicile, il arrive avec tout le nécessaire. Prévois simplement une chaise et un point d’eau à proximité.'],
      ['Dois-je payer en ligne ?', 'Certains professionnels demandent un acompte en ligne pour bloquer le créneau. Le reste se règle directement avec eux.'],
      ['Comment suivre l’arrivée de mon professionnel ?', 'Quand il part, tu reçois un lien vers son trajet estimé avec l’heure d’arrivée. Il signale aussi ses éventuels retards.'],
      ['Dans quelles villes BLADE est-il disponible ?', 'BLADE se lance en Île-de-France : Paris, Hauts-de-Seine, Seine-Saint-Denis, Val-de-Marne et au-delà.'],
    ] },
    en: { eyebrow: 'FAQ', title: 'Got a question?', items: [
      ['How much does a haircut cost?', 'Each barber sets their own prices, shown before you book. For home visits, travel fees are shown upfront.'],
      ['Does the barber bring their equipment?', 'Yes. For home visits they bring everything. Just have a chair and water nearby.'],
      ['Do I have to pay online?', 'Some barbers ask for an online deposit to hold the slot. The rest is paid to them directly.'],
      ['How do I follow my barber?', 'When they leave, you get a link to their estimated trip and arrival time. They also report delays.'],
      ['Where is BLADE available?', 'BLADE is launching in Île-de-France: Paris and the surrounding departments.'],
    ] },
    es: { eyebrow: 'Preguntas frecuentes', title: '¿Tienes una pregunta?', items: [
      ['¿Cuánto cuesta un corte?', 'Cada barbero fija sus precios, visibles antes de reservar. A domicilio, los gastos de desplazamiento se indican antes.'],
      ['¿El barbero trae su material?', 'Sí. A domicilio llega con todo lo necesario. Solo prepara una silla y agua cerca.'],
      ['¿Tengo que pagar online?', 'Algunos barberos piden un anticipo online para reservar. El resto se paga directamente.'],
      ['¿Cómo sigo a mi barbero?', 'Cuando sale, recibes un enlace a su trayecto estimado con la hora de llegada.'],
      ['¿Dónde está disponible BLADE?', 'BLADE empieza en Île-de-France: París y alrededores.'],
    ] },
  });
  useEffect(() => {
    const el = document.createElement('script'); el.type = 'application/ld+json'; el.id = 'bl-faq-ld';
    el.text = JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: c.items.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
    document.getElementById('bl-faq-ld')?.remove(); document.head.appendChild(el);
    return () => el.remove();
  }, [language]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section className="bl-section bl-faq" aria-labelledby="bl-faq-title">
    <div className="bl-head bl-reveal"><p className="bl-eyebrow">{c.eyebrow}</p><h2 id="bl-faq-title">{c.title}</h2></div>
    <div className="bl-faq-list">{c.items.map(([q, a]) => <details key={q} className="bl-reveal"><summary>{q}<ChevronDown size={20} aria-hidden="true" /></summary><p>{a}</p></details>)}</div>
  </section>;
}

/* ---------- Appel final ---------- */
export function FinalCta() {
  const { language } = useBladePreferences();
  const c = L(language, {
    fr: { title: 'Prêt pour ta prochaine coupe ?', text: 'Barber, coiffeuse, lockticien… trouve ton pro en quelques secondes, chez toi ou près de toi.', cta: 'Trouver mon pro' },
    en: { title: 'Ready for your next cut?', text: 'Find your barber in seconds, at home or nearby.', cta: 'Find my barber' },
    es: { title: '¿Listo para tu próximo corte?', text: 'Encuentra a tu barbero en segundos, en casa o cerca.', cta: 'Encontrar mi barbero' },
  });
  return <section className="bl-section bl-final bl-reveal" aria-labelledby="bl-final-title">
    <CalendarCheck size={34} aria-hidden="true" />
    <h2 id="bl-final-title">{c.title}</h2>
    <p>{c.text}</p>
    <Link to="/blade/client" className="bl-shift-btn bl3-btn bl3-btn-light">{c.cta} <ShiftArrow /></Link>
  </section>;
}
