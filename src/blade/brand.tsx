// Provider-branded views: accent color + font scope and the public profile.
import { GalleryMedia } from './gallery-media';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Star } from 'lucide-react';
import { BladeButton, EmptyState, Section, ArrowRight } from './common';
import { VerifiedBadge } from './plan';
import { LevelBadge } from './level';
import { canBook, profileBadge } from './discovery-model';
import { fmtPrice } from './data';
import { FONTS, brandVars, cleanLogoStyle, isVideoPath, layoutOf, logoStyleVars, shownAddress, widgetsOf, type FontKey, type LogoStyle, type Widget } from './customization-model';
import { pageOf, useMediaUrls, type OpeningHour, type PageSettings, type PublicPage } from './customization-data';
import { durationLabel, servicePrice } from './booking-place';
import { allowedModes, serviceDuration, type Mode } from '../../supabase/functions/_shared/blade-booking-rules';
import { groupServices, servicesCount } from './service-categories-model';
import type { Service } from './data';

/** Prestations rangées par catégorie (groupes repliables, le premier ouvert) ; sans catégorie, rendu inchangé. */
export function ServiceGroups({ data, children }: { data: Pick<PublicPage, 'services' | 'categories'>; children: (services: Service[]) => ReactNode }) {
  const groups = groupServices(data.services, data.categories);
  // ?categorie=… : lien direct vers une catégorie, seule ouverte à l'arrivée.
  const asked = new URLSearchParams(useLocation().search).get('categorie');
  const target = groups.some(g => g.id && g.id === asked) ? asked : null;
  const opened = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (target) opened.current?.scrollIntoView({ block: 'center' }); }, [target]);
  if (groups.length <= 1 && !groups[0]?.name) return <>{children(data.services)}</>;
  return <div className="blade-svc-groups">{groups.map((g, i) => <details key={g.id ?? 'autres'} ref={target && g.id === target ? opened : undefined} className="blade-svc-group" open={target ? g.id === target : i === 0}>
    <summary><strong>{g.name}</strong><small>{servicesCount(g.services.length)}</small></summary>
    {children(g.services)}
  </details>)}</div>;
}

export function useBrandFont(font: FontKey | string) {
  useEffect(() => {
    const f = FONTS[font as FontKey];
    if (!f?.google) return;
    const id = `blade-font-${font}`;
    if (document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id; link.rel = 'stylesheet'; link.href = `https://fonts.googleapis.com/css2?${f.google}&display=swap`;
    document.head.appendChild(link);
  }, [font]);
}
export function BrandScope({ accent, font, children, className = '' }: { accent: string; font: FontKey | string; children: ReactNode; className?: string }) {
  useBrandFont(font);
  return <div className={`blade-brand-scope ${className}`} style={brandVars(accent, font) as CSSProperties}>{children}</div>;
}
export function BrandLogo({ url, name, logoStyle }: { url?: string; name: string; logoStyle?: Partial<LogoStyle> | null }) {
  const bg = url ? cleanLogoStyle(logoStyle).bg : null;
  return <span className={`blade-brand-logo ${bg ? 'has-bg' : ''}`} style={url ? logoStyleVars(logoStyle) as CSSProperties : undefined}>{url ? <img src={url} alt={`Logo ${name}`} draggable={false} /> : name.trim().slice(0, 1).toUpperCase() || 'B'}</span>;
}

const DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const hm = (t: string) => t.slice(0, 5) === '00:00' ? '24:00' : t.slice(0, 5);
function Hours({ hours }: { hours: OpeningHour[] }) {
  const days = [1, 2, 3, 4, 5, 6, 0].map(d => ({ d, ranges: [...new Set(hours.filter(h => h.day_of_week === d).map(h => `${hm(h.start_time)}–${hm(h.end_time)}`))] }));
  return <dl className="blade-key-values">{days.map(({ d, ranges }) => <div key={d}><dt>{DAY_NAMES[d]}</dt><dd>{ranges.length ? ranges.join(', ') : 'Fermé'}</dd></div>)}</dl>;
}
function Stars({ value }: { value: number }) { return <>{Array.from({ length: 5 }, (_, i) => <Star key={i} size={14} className={i < Math.round(value) ? 'on' : ''} aria-hidden="true" />)}</>; }

/** Animation du logo à l'ouverture d'un profil : le logo apparaît en grand, puis rejoint sa place. */
function LogoIntro({ url, name, logoStyle }: { url?: string; name: string; logoStyle?: LogoStyle | null }) {
  const [on, setOn] = useState(() => typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => { if (!on) return; const t = window.setTimeout(() => setOn(false), 1700); return () => window.clearTimeout(t); }, [on]);
  if (!on) return null;
  return <div className="blade-logo-intro" aria-hidden="true" onClick={() => setOn(false)}>
    <span className="blade-logo-intro-ring" /><span className="blade-logo-intro-ring is-2" />
    <span className="blade-logo-intro-logo"><BrandLogo url={url} name={name} logoStyle={logoStyle} /></span>
    <span className="blade-logo-intro-name">{name}</span>
  </div>;
}

export function ProviderProfileView({ data, preview = false, intro = !preview, layout: layoutOverride }: { data: PublicPage; preview?: boolean; intro?: boolean; layout?: string }) {
  const page = pageOf(data);
  const bookable = canBook(data);
  const badge = profileBadge(data.complete);
  const banner = badge && <p className="blade-checklist-banner" role="status"><strong>{badge}</strong> — Ce professionnel n’a pas encore terminé son profil.{!bookable && ' Aucune prestation avec tarif n’est disponible pour le moment.'}</p>;
  const widgets = widgetsOf(page);
  const urls = useMediaUrls([page.logo_path, page.cover_path, ...page.gallery_paths]);
  const category = new URLSearchParams(useLocation().search).get('categorie');
  const book = `/blade/client/reserver?pro=${data.provider_id}${category && data.categories?.some(c => c.id === category) ? `&categorie=${category}` : ''}`;
  const modes = allowedModes(page.booking_modes);
  const place = shownAddress(page, data.is_lcs);
  const avg = data.reviews.length ? data.reviews.reduce((s, r) => s + r.rating, 0) / data.reviews.length : null;
  const gallery = page.gallery_paths.filter(p => urls[p]);
  const logoUrl = page.logo_path ? urls[page.logo_path] : undefined;
  // L'animation attend le logo (s'il y en a un) pour ne pas montrer l'initiale puis l'image.
  const logoReady = !page.logo_path || !!logoUrl;

  const render = (w: Widget): ReactNode => {
    const t = (fallback: string) => w.title || fallback;
    switch (w.type) {
      case 'about': return page.bio ? <Section title={t('Présentation')}><p className="blade-brand-bio">{page.bio}</p></Section> : null;
      case 'social': return (page.instagram || page.tiktok) ? <Section title={t('Réseaux sociaux')}><p className="blade-brand-links">
        {page.instagram && <a href={`https://instagram.com/${page.instagram}`} target="_blank" rel="noopener noreferrer">Instagram @{page.instagram}</a>}
        {page.tiktok && <a href={`https://www.tiktok.com/@${page.tiktok}`} target="_blank" rel="noopener noreferrer">TikTok @{page.tiktok}</a>}
      </p></Section> : null;
      case 'services': return <Section title={t('Prestations')}>{data.services.length ? <ServiceGroups data={data}>{list => <div className="blade-provider-list">{list.map(s => <article key={s.id}><div><h3>{s.name}</h3>{s.description && <p>{s.description}</p>}<small>{durationLabel(s, modes.length === 1 ? modes[0] : null)}</small></div><strong>{fmtPrice(s.price)}</strong>{bookable && !preview && <BladeButton asChild variant="default"><Link to={`${book}&prestation=${s.id}`}>Réserver</Link></BladeButton>}</article>)}</div>}</ServiceGroups> : <EmptyState icon="scissors" title="Aucune prestation en ligne" compact />}</Section>;
      case 'gallery': return page.gallery_paths.length ? <Section title={t('Galerie')}><div className="blade-gallery-grid">{gallery.map(p => <figure key={p}><GalleryMedia path={p} url={urls[p]} label={`Réalisation de ${data.name}`} settings={page.gallery_media[p]}/></figure>)}</div></Section> : null;
      case 'reviews': return <Section title={t('Avis clients')}>{data.reviews.length ? <ul className="blade-live-reviews">{data.reviews.map(r => <li key={r.id}><div><strong>{r.client_name}</strong><span aria-label={`${r.rating} sur 5`}><Stars value={r.rating} /></span></div>{r.comment && <p>{r.comment}</p>}<small>{new Date(r.created_at).toLocaleDateString('fr-FR')}</small></li>)}</ul> : <EmptyState icon="message" title="Pas encore d’avis" compact />}</Section>;
      case 'hours': return data.hours.length ? <Section title={t('Horaires')}><Hours hours={data.hours} /></Section> : null;
      case 'map': return <Section title={t('Adresse et zone')}><dl className="blade-key-values">
        {modes.includes('domicile') && <div><dt>Sur place</dt><dd>{place || page.city || 'Adresse communiquée à la réservation'}</dd></div>}
        {modes.includes('deplacement') && <div><dt>À domicile</dt><dd>{data.name} se déplace chez toi{page.city ? ` · autour de ${page.city}` : ''}</dd></div>}
      </dl>{(place || page.city) && <p><a className="blade-text-link" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(place || page.city || '')}`} target="_blank" rel="noopener noreferrer">Voir sur la carte <ArrowRight size={16} /></a></p>}</Section>;
      case 'booking': return !bookable ? null : <div className="blade-widget-cta"><div><strong>{w.title || `Réserve avec ${data.name}`}</strong><span>En ligne, en quelques secondes.</span></div>{preview ? <BladeButton variant="default">Réserver</BladeButton> : <BladeButton asChild variant="default"><Link to={book}>Réserver</Link></BladeButton>}</div>;
      case 'text': return w.text ? <Section title={w.title || 'Bon à savoir'}><p className="blade-widget-text">{w.text}</p></Section> : null;
      default: return null;
    }
  };

  const layout = layoutOf(layoutOverride ?? page.layout);
  if (layout !== 'classique') {
    const ctx: LayoutCtx = { data, page, widgets, urls, gallery, logoUrl, avg, place, modes, book, preview, render };
    return <BrandScope accent={page.accent_color} font={page.font_key} className={`blade-layout blade-layout-${layout}`}>
      {intro && logoReady && <LogoIntro url={logoUrl} name={data.name} logoStyle={page.logo_style} />}
      {banner}
      {layout === 'agenda' ? <AgendaLayout key={data.provider_id} {...ctx} /> : layout === 'vitrine' ? <VitrineLayout {...ctx} /> : <SalonLayout {...ctx} />}
    </BrandScope>;
  }

  return <BrandScope accent={page.accent_color} font={page.font_key}>
    {intro && logoReady && <LogoIntro url={logoUrl} name={data.name} logoStyle={page.logo_style} />}
    {banner}
    <header className={`blade-brand-hero ${intro ? 'has-intro' : ''}`}>
      <div className="blade-brand-cover">{page.cover_path && urls[page.cover_path] && <img src={urls[page.cover_path]} alt="" />}</div>
      <div className="blade-brand-identity">
        <BrandLogo url={logoUrl} name={data.name} logoStyle={page.logo_style} />
        <div><p className="blade-eyebrow">Professionnel</p><h1>{data.name}</h1>{data.is_premium && <VerifiedBadge/>}<LevelBadge provider={data.provider_id}/>{page.city && <p>{page.city}</p>}
          {avg !== null && <span className="blade-rating" aria-label={`Note ${avg.toFixed(1)} sur 5`}><strong>{avg.toFixed(1).replace('.', ',')}</strong><Stars value={avg} /></span>}</div>
        {bookable && !preview && <BladeButton asChild variant="default"><Link to={book}>Réserver</Link></BladeButton>}
      </div>
    </header>
    <div className="blade-widgets">
      {widgets.map(w => { const node = render(w); return node ? <div key={w.id} className={`blade-widget blade-widget-${w.size}`}>{node}</div> : null; })}
    </div>
  </BrandScope>;
}

// ---- Modèles de page (Agenda, Vitrine, Salon) : mêmes données que le profil classique, autre mise en page ----
type LayoutCtx = {
  data: PublicPage; page: PageSettings; widgets: Widget[]; urls: Record<string, string>; gallery: string[]; logoUrl?: string;
  avg: number | null; place: string | null; modes: ReturnType<typeof allowedModes>; book: string; preview: boolean; render: (w: Widget) => ReactNode;
};
const has = (c: LayoutCtx, type: Widget['type']) => c.widgets.some(w => w.type === type);
const others = (c: LayoutCtx, skip: Widget['type'][]) => c.widgets.filter(w => !skip.includes(w.type));
const fmtAvg = (avg: number) => avg.toFixed(1).replace('.', ',');
const LAYOUT_SECTION_TITLES: Partial<Record<Widget['type'], string>> = { gallery: 'Réalisations', reviews: 'Avis clients', hours: 'Horaires', map: 'Adresse et zone' };

function BookLink({ c, to, children, className }: { c: LayoutCtx; to?: string; children: ReactNode; className?: string }) {
  if (!canBook(c.data)) return null;
  return c.preview ? <BladeButton variant="default" className={className}>{children}</BladeButton>
    : <BladeButton asChild variant="default" className={className}><Link to={to ?? c.book}>{children}</Link></BladeButton>;
}
function Rating({ c }: { c: LayoutCtx }) {
  return c.avg !== null ? <span className="blade-rating" aria-label={`Note ${fmtAvg(c.avg)} sur 5`}><strong>{fmtAvg(c.avg)}</strong><Stars value={c.avg} /><small>{c.data.reviews.length} avis</small></span> : null;
}
function PlaceFacts({ c }: { c: LayoutCtx }) {
  const { page, data, modes, place } = c;
  return <>
    {modes.includes('domicile') && <div><dt>Sur place</dt><dd>{place || page.city || 'Adresse communiquée à la réservation'}</dd></div>}
    {modes.includes('deplacement') && <div><dt>À domicile</dt><dd>{data.name} se déplace chez toi{page.city ? ` · autour de ${page.city}` : ''}</dd></div>}
  </>;
}
function Media({ c, path }: { c: LayoutCtx; path: string }) {
  return <GalleryMedia path={path} url={c.urls[path]} label={`Réalisation de ${c.data.name}`} settings={c.page.gallery_media[path]}/>;
}
function priceRange(c: LayoutCtx) {
  const p = c.data.services.map(s => Number(s.price)).filter(n => Number.isFinite(n));
  if (!p.length) return null;
  const lo = Math.min(...p), hi = Math.max(...p);
  return lo === hi ? fmtPrice(lo) : `De ${fmtPrice(lo)} à ${fmtPrice(hi)}`;
}

/** Agenda : fiche à gauche, choix de la prestation à droite, puis le calendrier de réservation. */
function AgendaLayout(c: LayoutCtx) {
  const { data, page } = c;
  const [picked, setPicked] = useState<string | null>(null);
  const [choice, setChoice] = useState<Mode>('deplacement');
  const mode = c.modes.includes(choice) ? choice : c.modes[0];
  const services = data.services.flatMap(s => {
    const price = servicePrice(s, data.is_lcs, mode);
    return price === null ? [] : [{ ...s, price }];
  });
  const service = services.find(s => s.id === picked);
  const more = others(c, ['services', 'booking', 'about', 'social', 'map']);
  return <div className="blade-la">
    <aside className="blade-la-who">
      <BrandLogo url={c.logoUrl} name={data.name} logoStyle={page.logo_style} />
      <div><h1>{data.name}</h1>{data.is_premium && <VerifiedBadge />}<LevelBadge provider={data.provider_id}/>{page.city && <p>{page.city}</p>}<Rating c={c} /></div>
      <dl className="blade-key-values"><PlaceFacts c={c} /></dl>
      {page.bio && <p className="blade-brand-bio">{page.bio}</p>}
      {(page.instagram || page.tiktok) && c.render({ id: 'social', type: 'social', size: 'full' })}
    </aside>
    {canBook(data) && <section className="blade-la-flow" aria-label={`Réserver avec ${data.name}`}>
      <div className={`blade-la-step ${service ? 'is-done' : ''}`}>
        <div className="blade-la-mode-heading">
          <h2><span className="blade-la-num">1</span>Choisis ta prestation</h2>
          {c.modes.length === 2 && <div className="blade-la-mode blade-tabs" role="group" aria-label="Lieu de la prestation">
            {(['deplacement', 'domicile'] as const).map(place =>
              <BladeButton key={place} type="button" className={mode === place ? 'active' : ''} aria-pressed={mode === place}
                onClick={() => {
                  setChoice(place);
                  if (service && servicePrice(service, data.is_lcs, place) === null) setPicked(null);
                }}>{place === 'deplacement' ? 'À domicile' : 'Sur place'}</BladeButton>)}
          </div>}
        </div>
        {services.length ? <ServiceGroups data={{ services, categories: data.categories }}>{list => <div className="blade-la-services" role="group" aria-label="Prestations">
          {list.map(s => <button type="button" key={s.id} className="blade-la-service" aria-pressed={picked === s.id} onClick={() => setPicked(s.id)}>
            <span><strong>{s.name}</strong>{s.description && <small>{s.description}</small>}</span>
            <span className="blade-la-dur">{serviceDuration(s, mode)} min</span><strong className="blade-la-price">{fmtPrice(s.price)}</strong>
          </button>)}
        </div>}</ServiceGroups> : <EmptyState icon="scissors" title={data.services.length ? "Aucune prestation pour ce lieu" : "Aucune prestation en ligne"} compact />}
      </div>
      <div className={`blade-la-step ${service ? '' : 'is-locked'}`}>
        <h2><span className="blade-la-num">2</span>Choisis ton créneau</h2>
        <div className="blade-la-recap">
          <p>{service ? <><strong>{service.name}</strong> · {serviceDuration(service, mode)} min · {fmtPrice(service.price)}</> : 'Sélectionne d’abord une prestation.'}</p>
          {service ? <BookLink c={c} to={`${c.book}&prestation=${service.id}&lieu=${mode}`}>Voir les créneaux</BookLink> : <BladeButton variant="default" disabled>Voir les créneaux</BladeButton>}
        </div>
        <p className="blade-note">Choisis ensuite la date et l’heure.</p>
      </div>
    </section>}
    {more.length > 0 && <div className="blade-la-more">
      {more.map(w => { const node = c.render(w); return node ? <details key={w.id} className="blade-la-fold"><summary>{w.title || (w.type === 'text' ? 'Bon à savoir' : LAYOUT_SECTION_TITLES[w.type] ?? 'Infos')}</summary>{node}</details> : null; })}
    </div>}
  </div>;
}

/** Vitrine : grande couverture, réalisations d'abord, prestations en cartes, bouton fixe sur mobile. */
function VitrineLayout(c: LayoutCtx) {
  const { data, page, urls } = c;
  const showGallery = has(c, 'gallery') && c.gallery.length > 0;
  const rest = others(c, ['services', 'booking', 'gallery']);
  const from = data.services.length ? Math.min(...data.services.map(s => Number(s.price))) : null;
  return <div className="blade-lv">
    <header className="blade-lv-hero">
      <div className="blade-lv-cover">{page.cover_path && urls[page.cover_path] && <img src={urls[page.cover_path]} alt="" />}</div>
      <div className="blade-lv-id">
        <BrandLogo url={c.logoUrl} name={data.name} logoStyle={page.logo_style} />
        <div><h1>{data.name}</h1>{data.is_premium && <VerifiedBadge />}<LevelBadge provider={data.provider_id}/>
          <p className="blade-lv-meta"><Rating c={c} />{page.city && <span>{page.city}</span>}{from !== null && <span>Dès {fmtPrice(from)}</span>}</p></div>
        <BookLink c={c} className="blade-lv-book">Réserver</BookLink>
      </div>
    </header>
    {showGallery && <Section title="Réalisations"><div className={`blade-lv-gallery n-${Math.min(c.gallery.length, 5)}`}>
      {c.gallery.slice(0, 5).map(p => <figure key={p}><Media c={c} path={p} /></figure>)}
    </div>{c.gallery.length > 5 && <p className="blade-note">{c.gallery.length - 5} autres réalisations</p>}</Section>}
    <Section title="Prestations">{data.services.length ? <ServiceGroups data={data}>{list => <div className="blade-lv-cards">
      {list.map(s => { const i = data.services.indexOf(s); return <article key={s.id} className="blade-lv-card">
        {c.gallery[i] && !isVideoPath(c.gallery[i]) && <img src={urls[c.gallery[i]]} alt="" loading="lazy" />}
        <div><h3>{s.name}</h3>{s.description && <p>{s.description}</p>}
          <div className="blade-lv-card-row"><span><strong>{fmtPrice(s.price)}</strong> · {durationLabel(s, c.modes.length === 1 ? c.modes[0] : null)}</span><BookLink c={c} to={`${c.book}&prestation=${s.id}`}>Réserver</BookLink></div></div>
      </article>; })}
    </div>}</ServiceGroups> : <EmptyState icon="scissors" title="Aucune prestation en ligne" compact />}</Section>
    <div className="blade-lv-rest">{rest.map(w => { const node = c.render(w); return node ? <div key={w.id}>{node}</div> : null; })}</div>
    {canBook(data) && !c.preview && <div className="blade-lv-sticky"><span><strong>{data.name}</strong>{from !== null && <small>Dès {fmtPrice(from)}{c.avg !== null ? ` · ${fmtAvg(c.avg)} ★` : ''}</small>}</span><BookLink c={c}>Réserver</BookLink></div>}
  </div>;
}

/** Salon : en-tête avec adresse et note, mosaïque de photos, onglets, encadrés réservation, adresse et horaires. */
function SalonLayout(c: LayoutCtx) {
  const { data, page, urls } = c;
  const photos = [page.cover_path && urls[page.cover_path] ? page.cover_path : null, ...c.gallery.filter(p => !isVideoPath(p))].filter(Boolean).slice(0, 5) as string[];
  const address = c.place || page.city;
  const range = priceRange(c);
  const showReviews = has(c, 'reviews');
  const extra = others(c, ['services', 'booking', 'reviews', 'hours', 'map', 'gallery']);
  return <div className="blade-ls">
    <header className="blade-ls-head">
      <h1>{data.name}</h1>{data.is_premium && <VerifiedBadge />}<LevelBadge provider={data.provider_id}/>
      <p className="blade-ls-line"><Rating c={c} />{address && <span>{address}</span>}{c.modes.includes('deplacement') && <span>Se déplace à domicile</span>}</p>
      {photos.length > 0 && <div className={`blade-ls-photos n-${photos.length}`}>{photos.map(p => <figure key={p}>{page.gallery_media[p]?.music ? <GalleryMedia path={p} url={urls[p]} label={`Réalisation de ${data.name}`} settings={page.gallery_media[p]}/> : <img src={urls[p]} alt="" loading={p === photos[0] ? "eager" : "lazy"} fetchPriority={p === photos[0] ? "high" : "auto"} />}</figure>)}</div>}
    </header>
    <nav className="blade-ls-tabs" aria-label="Sections"><a href="#prestations">Prestations</a>{showReviews && <a href="#avis">Avis</a>}{extra.length > 0 && <a href="#a-propos">À propos</a>}</nav>
    <div className="blade-ls-grid">
      <div className="blade-ls-main">
        <section id="prestations"><h2>Prestations</h2>{data.services.length ? <ServiceGroups data={data}>{list => <div className="blade-ls-services">
          {list.map(s => <div key={s.id} className="blade-ls-service">
            <span><strong>{s.name}</strong>{s.description && <small>{s.description}</small>}</span>
            <span className="blade-la-dur">{durationLabel(s, c.modes.length === 1 ? c.modes[0] : null)}</span><strong className="blade-la-price">{fmtPrice(s.price)}</strong>
            {!canBook(data) ? null : c.preview ? <BladeButton>Choisir</BladeButton> : <BladeButton asChild><Link to={`${c.book}&prestation=${s.id}`}>Choisir</Link></BladeButton>}
          </div>)}
        </div>}</ServiceGroups> : <EmptyState icon="scissors" title="Aucune prestation en ligne" compact />}</section>
        {showReviews && <section id="avis">{c.render({ id: 'reviews', type: 'reviews', size: 'full' })}</section>}
        {extra.length > 0 && <section id="a-propos">{extra.map(w => { const node = c.render(w); return node ? <div key={w.id}>{node}</div> : null; })}</section>}
      </div>
      <aside className="blade-ls-side">
        {canBook(data) && <div className="blade-ls-box"><strong>Réserver avec {data.name}</strong>{range && <p>{range}</p>}<BookLink c={c} className="blade-ls-book">Prendre rendez-vous</BookLink></div>}
        <div className="blade-ls-box"><strong>Adresse et zone</strong><dl className="blade-key-values"><PlaceFacts c={c} /></dl>
          {address && <a className="blade-text-link" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer">Voir sur la carte <ArrowRight size={16} /></a>}</div>
        {data.hours.length > 0 && <div className="blade-ls-box"><strong>Horaires</strong><Hours hours={data.hours} /></div>}
      </aside>
    </div>
  </div>;
}
