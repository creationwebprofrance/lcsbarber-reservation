import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { ShoppingBag, Search, CalendarDays, MessageSquare, UserRound, House, UsersRound, ChartNoAxesColumnIncreasing, MapPin, Car, Bell, Scissors, Coins, CreditCard, MoreHorizontal, ChevronDown, ChevronRight, ArrowRight, X, Plus, SlidersHorizontal, ArrowLeft, LoaderCircle, CircleAlert, Check, Menu, Image, Calculator, Settings, Gift, Palette, type LucideIcon, Star } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { SLOT_REQUESTS_ACTIVE } from './request-model';
import { usePublicProviders, signOutToHome, useSession, isoDate, useProviderData, useSlotRequests } from './data';
import { useMyModes } from './customization-data';
import { proAccess } from './provider-admin-model';
import { clientLinks, openRequests, pendingCount, proNav, proNavFor, proSecondaryLinks, type ProNavItem, monthCells, validateLocalValue } from './model';
import type { PublicProvider } from './discovery-model';
import { OpenMap } from './OpenMap';
import { PreferenceControls, useBladePreferences } from './preferences';
import type { TextKey } from './translations';
import { ProHome } from './pro-home';
import { CHECKLIST_PATHS, ProfileChecklistBanner, ProfileChecklistScreen, useProfileChecklist } from './profile-checklist';
const navKeys:Record<string,TextKey>={'Recherche':'search','Rendez-vous':'appointments','Messages':'messages','Profil':'myProfile','Dashboard':'dashboard','Agenda':'agenda','Prix':'prices','Clients':'clients','Emails':'emails','Prestations':'services','Mon véhicule':'vehicle','Chat coiffeurs':'offers'};

const icons: Record<string, LucideIcon> = { search: Search, calendar: CalendarDays, message: MessageSquare, user: UserRound, home: House, users: UsersRound, chart: ChartNoAxesColumnIncreasing, pin: MapPin, car: Car, bell: Bell, scissors: Scissors, coins: Coins, card: CreditCard, more: MoreHorizontal, image: Image, calculator: Calculator, settings: Settings, gift: Gift, palette: Palette, shop: ShoppingBag, star: Star };
export function Icon({ name, ...props }: { name: string; size?: number; className?: string }) { const Component = icons[name] || CircleAlert; return <Component size={20} aria-hidden="true" {...props} />; }
export function BladeButton({ className = '', variant = 'outline', ...props }: ButtonProps) { return <Button variant={variant} {...props} className={`blade-button ${variant === 'default' ? 'blade-primary' : ''} ${className}`} />; }
export function BladeLogo() { return <Link className="blade-logo" to="/blade" aria-label="BLADE Hairstyle — accueil"><span className="blade-lockup"><img src="/blade/logo-black.png" alt="BLADE" width="1920" height="402" /><span className="blade-hairstyle" aria-hidden="true">Hairstyle</span><span className="blade-tagline" aria-hidden="true">For men &amp; women</span></span></Link>; }
export function DisabledAction({ children, reason = 'Indisponible : aucune connexion dans cette phase.', icon = 'card' }: { children: ReactNode; reason?: string; icon?: string }) { const id = useId(); return <div className="blade-disabled-action"><BladeButton variant="default" disabled aria-describedby={id}><Icon name={icon} />{children}</BladeButton><small id={id}>{reason}</small></div>; }
export function Modal({ title, children, onClose, busy = false }: { title: string; children: ReactNode; onClose: () => void; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  useEffect(() => { const dialog = ref.current; const previous = document.activeElement; dialog?.showModal(); return () => { dialog?.close(); if (previous instanceof HTMLElement) previous.focus(); }; }, []);
  return <dialog ref={ref} className="blade-modal" aria-labelledby={id} onCancel={e => { if (busy) e.preventDefault(); else onClose(); }} onClick={e => { if (!busy && e.target === ref.current) onClose(); }}><header><div><BladeLogo /><h2 id={id}>{title}</h2></div><BladeButton aria-label="Fermer" disabled={busy} onClick={onClose}><X size={20} /></BladeButton></header><div className="blade-modal-content">{children}</div></dialog>;
}
export function AccountHeader({ pro = false }: { pro?: boolean }) {
  const {t}=useBladePreferences(); const [open, setOpen] = useState(false); const { session, firstName } = useSession(); const accountState = !session ? 'visitor' : firstName ? 'named' : 'missing'; const location = useLocation(); const holder = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => { const close = (e: MouseEvent) => { if (holder.current && !holder.current.contains(e.target as Node)) setOpen(false); }; document.addEventListener('click', close); return () => document.removeEventListener('click', close); }, []);
  const name = firstName;
  return <header className={`blade-header ${pro ? 'blade-header-pro' : ''}`}><div className="blade-header-inner"><div className="blade-brand"><BladeLogo /><span>Espace {pro ? 'professionnel' : 'client'}</span></div>{!pro && <nav className="blade-client-top" aria-label="Navigation client">{clientLinks.map(l => <NavLink end to={l.path} key={l.path}>{l.label}</NavLink>)}</nav>}<PreferenceControls/><div className="blade-account" ref={holder}><BladeButton className="blade-account-trigger" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Menu du compte" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}><span className="blade-greeting" title={name}>{accountState === 'visitor' ? t('login') : accountState === 'missing' ? t('account') : <><span>{t('greeting')}</span><strong>{name}</strong></>}</span><span className="blade-avatar"><UserRound size={18} /></span><ChevronDown size={14} /></BladeButton>{open && <div className="blade-account-menu" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}><Link to={pro ? '/blade/pro/profil' : '/blade/client/profil'}><UserRound size={18} />{t('myProfile')}</Link><div className="blade-menu-divider" />{session ? <button type="button" className="blade-menu-button" onClick={() => { void signOutToHome(); }}><ArrowLeft size={18} />{t('logout')}</button> : <Link to={`/blade/connexion?espace=${pro ? 'pro' : 'client'}`}><UserRound size={18} />{t('login')}</Link>}</div>}</div></div></header>;
}
const agendaPath = '/blade/pro/agenda';
function NavItem({ item, count = 0 }: { item: { path: string; label: string; icon: string }; count?: number }) {
  const { t } = useBladePreferences();
  return <NavLink to={item.path} end><span className="blade-nav-icon"><Icon name={item.icon} />
      {item.path === agendaPath && count > 0 && <span className="blade-agenda-count" role="img" aria-label={count + (count === 1 ? ' demande à valider' : ' demandes à valider')}>{count > 9 ? '9+' : count}</span>}
    </span>
    <span>{navKeys[item.label] ? t(navKeys[item.label]) : item.label}</span>
  </NavLink>;
}

// One account = one space: providers (admin role) cannot use the client space and clients cannot use the pro space.
function SpaceGuard({ pro, children }: { pro: boolean; children: ReactNode }) {
  const { session, isPro, wantsPro, ready } = useSession();
  if (!ready) return null;
  // Compte créé pour l'espace pro, inscription prestataire pas encore remplie.
  if (session && wantsPro) return <Navigate to="/blade/devenir-pro" replace />;
  if (!session || isPro === pro) return <>{children}</>;
  // Connecté dans l'autre espace : on mène directement le compte vers le sien.
  return <Navigate to={isPro ? '/blade/pro' : '/blade/client'} replace />;
}
export function ClientLayout() { return <SpaceGuard pro={false}><div className="blade-app blade-client"><a href="#blade-content" className="blade-skip">Aller au contenu</a><AccountHeader /><main id="blade-content" className="blade-main" tabIndex={-1}><RouteFade><Outlet /></RouteFade></main><nav className="blade-bottom blade-client-bottom" aria-label="Navigation client">{clientLinks.map(l => <NavItem key={l.path} item={l} />)}</nav></div></SpaceGuard>; }
function ProNavGroup({ item }: { item: ProNavItem }) {
  const location = useLocation();
  const active = !!item.children?.some(c => c.path === location.pathname);
  const [open, setOpen] = useState(active);
  useEffect(() => { if (active) setOpen(true); }, [active]);
  return <div className="blade-nav-group">
    <button type="button" className={`blade-nav-group-trigger${active ? ' active' : ''}`} aria-expanded={open} onClick={() => setOpen(o => !o)}>
      <Icon name={item.icon} /><span>{item.label}</span><ChevronRight size={16} className={`blade-nav-chevron${open ? ' open' : ''}`} />
    </button>
    {open && <div className="blade-nav-children">{item.children?.map(c => <NavLink key={c.path} to={c.path} end>{c.label}</NavLink>)}</div>}
  </div>;
}
/** Fondu à chaque changement de page (coupé par la règle globale prefers-reduced-motion). */
function RouteFade({ children }: { children: ReactNode }) { const { pathname } = useLocation(); return <div key={pathname} className="blade-route">{children}</div>; }

type ProData = ReturnType<typeof useMyModes> & {
  provider: ReturnType<typeof useSession>['provider'];
  state: ReturnType<typeof useProviderData>;
  requests: ReturnType<typeof useSlotRequests> | null;
  today: string;
  reload: () => void;
};
const ProDataContext = createContext<ProData | null>(null);
export function useProData() {
  const value = useContext(ProDataContext);
  if (!value) throw new Error('ProLayout requis');
  return value;
}

export function ProLayout() {
  const [more, setMore] = useState(false); const location = useLocation(); useEffect(() => setMore(false), [location.pathname]);
  const account = useSession();
  const { session, provider, isSuperadmin, isAdmin } = account;
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(n => n + 1), []);
  const active = !!session && provider?.status === 'active';
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(reload, 60_000);
    return () => window.clearInterval(timer);
  }, [active, reload]);
  const today = isoDate(new Date());
  // La RLS de bookings ne permet pas un count direct pour les pros ordinaires.
  const state = useProviderData(account, location.key, refresh);
  const canReadSlots = active && isAdmin && SLOT_REQUESTS_ACTIVE;
  const slots = useSlotRequests(canReadSlots, today, location.key, refresh);
  const bookings = state.data?.bookings ?? [];
  const requests = canReadSlots ? { ...slots, data: slots.data && openRequests(slots.data, bookings) } : null;
  const count = pendingCount(requests?.data?.length ?? 0, bookings, today);
  // Les horaires se gèrent pour tous dans l'agenda (/blade/pro/horaires y redirige).
  const page = useMyModes(active ? provider.id : null);
  const nav = proNavFor(proNav, page.modes, isSuperadmin || page.isLcs);
  const secondary = isSuperadmin ? [...proSecondaryLinks, { path: '/blade/pro/superadmin', label: 'Superadmin', icon: 'settings' }] : proSecondaryLinks;
  // Signed-out visitors keep each page's own sign-in prompt; signed-in accounts follow their provider status.
  const access = !session || (isAdmin && !provider) ? 'open' : proAccess(provider, isSuperadmin);
  // Profil obligatoire : hors superadmin, un profil incomplet ne donne accès qu'aux pages pour le remplir.
  const checklist = useProfileChecklist(access === 'open' && !!provider && !isSuperadmin, location.pathname);
  const mustComplete = !!checklist && !checklist.complete;
  const checklistOpen = CHECKLIST_PATHS.includes(location.pathname);
  const content = !mustComplete ? <Outlet /> : checklistOpen ? <><ProfileChecklistBanner c={checklist} /><Outlet /></> : <ProfileChecklistScreen c={checklist} />;
  const onSubPage = nav.some(i => i.children?.some(c => c.path === location.pathname)) || secondary.some(l => l.path === location.pathname);
  return <SpaceGuard pro><div className="blade-app blade-pro"><a href="#blade-content" className="blade-skip">Aller au contenu</a><AccountHeader pro /><aside className="blade-pro-rail"><nav aria-label="Navigation professionnelle">{nav.filter(item => !item.hidden).map(item => item.children ? <ProNavGroup key={item.label} item={item} /> : <NavItem key={item.path} count={count} item={item as { path: string; label: string; icon: string }} />)}</nav><div className="blade-rail-bottom"><nav aria-label="Compte et réglages">{secondary.map(l => <NavItem key={l.path} item={l} />)}</nav></div></aside><main id="blade-content" className="blade-main" tabIndex={-1}>{access === 'open' ? <ProDataContext.Provider value={{ provider, state, requests, today, reload, ...page }}><RouteFade>{active && location.pathname.replace(/\/$/, '') === '/blade/pro' && <ProHome provider={provider.id} name={provider.display_name}/>}{content}</RouteFade></ProDataContext.Provider> : <ProviderStatusScreen status={access} />}</main><nav className="blade-bottom blade-pro-bottom" aria-label="Navigation professionnelle"><NavItem item={{ path: '/blade/pro', label: 'Dashboard', icon: 'chart' }} /><NavItem item={{ path: '/blade/pro/prix', label: 'Prix', icon: 'coins' }} /><NavItem item={{ path: '/blade/pro/clients', label: 'Clients', icon: 'users' }} /><BladeButton className={more || onSubPage ? 'active' : ''} onClick={() => setMore(!more)} aria-expanded={more}><Menu size={20} /><span>Menu</span></BladeButton></nav>{more && <Modal title="Menu" onClose={() => setMore(false)}><nav className="blade-more-nav" aria-label="Toutes les rubriques professionnelles">{nav.filter(item => !item.hidden).map(item => item.children ? <div key={item.label} className="blade-more-group"><strong>{item.label}</strong>{item.children.map(c => <NavLink key={c.path} to={c.path} end>{c.label}</NavLink>)}</div> : <NavItem key={item.path} count={count} item={{ ...item, path: item.path ?? "/blade/pro" }} />)}<div className="blade-menu-divider" />{secondary.map(l => <NavLink key={l.path} to={l.path} end><Icon name={l.icon} /><span>{l.label}</span></NavLink>)}</nav></Modal>}</div></SpaceGuard>;
}
export function PageHeading({ title, description, action, pro = false }: { title: string; description?: string; action?: ReactNode; pro?: boolean }) { return <div className="blade-page-heading"><div><p className="blade-eyebrow">{pro ? 'Professionnel' : 'Client'} <span>/</span> {title === 'Autour de vous' ? 'Recherche' : title}</p><h1>{title}</h1>{description && <p className="blade-lead">{description}</p>}</div>{action}</div>; }
export function Section({ title, children, action, className = '' }: { title: string; children: ReactNode; action?: ReactNode; className?: string }) { return <section className={`blade-section ${className}`}><div className="blade-section-heading"><h2>{title}</h2>{action}</div>{children}</section>; }
export function EmptyState({ title, description, icon = 'calendar', action, compact = false }: { title: string; description?: string; icon?: string; action?: ReactNode; compact?: boolean }) { return <div className={`blade-empty ${compact ? 'blade-empty-compact' : ''}`}><div className="blade-empty-icon"><Icon name={icon} size={30}/></div><h3>{title}</h3>{description && <p>{description}</p>}{action}</div>; }
export function MetricCard({ title, unit, definition, period = 'Cette période', icon = 'coins' }: { title: string; unit: string; definition: string; period?: string; icon?: string }) { return <article className="blade-metric"><div><Icon name={icon} /><span>{unit}</span></div><h2>{title}</h2><strong aria-label={`${title} : aucune donnée`}>—</strong><small>{period}</small><details><summary>Définition</summary><p>{definition}</p></details></article>; }
export function ResponsiveList({ columns, title, icon = 'calendar', description = 'Aucune donnée pour cette période.' }: { columns: string[]; title: string; icon?: string; description?: string }) { return <div className="blade-responsive-list"><div className="blade-list-columns">{columns.map(c => <span key={c}>{c}</span>)}</div><EmptyState icon={icon} title={title} description={description} /></div>; }
export function PeriodFilter({ onChange }: { onChange?: (period: string) => void }) { const [period, setPeriod] = useState('Ce mois'); return <div className="blade-period"><label><CalendarDays size={18}/><select aria-label="Période" value={period} onChange={e => { setPeriod(e.target.value); onChange?.(e.target.value); }}><option>Aujourd’hui</option><option>Cette semaine</option><option>Ce mois</option><option>Cette année</option><option>Période personnalisée</option></select></label>{period === 'Période personnalisée' && <div className="blade-date-range"><label>Du<input type="date" /></label><label>Au<input type="date" /></label></div>}</div>; }
export type Field = { label: string; kind?: string; options?: string[]; full?: boolean; hint?: string };
export function LocalField({ label, kind = 'text', options, hint }: Field) { const id = useId(); const [value, setValue] = useState(''); const [touched,setTouched] = useState(false); const error = touched ? validateLocalValue(value,kind) : ''; return <div className="blade-field"><label htmlFor={id}>{label}</label>{options ? <select id={id} value={value} onChange={e => setValue(e.target.value)}><option value="">Sélectionner</option>{options.map(o => <option key={o}>{o}</option>)}</select> : kind === 'textarea' ? <textarea id={id} value={value} onChange={e=>setValue(e.target.value)} /> : <input id={id} type={kind} value={value} onChange={e => setValue(e.target.value)} onBlur={()=>setTouched(true)} aria-invalid={Boolean(error)} aria-describedby={hint || error ? `${id}-note` : undefined} />}{(error || hint) && <small id={`${id}-note`} className={error ? 'blade-error' : ''}>{error || hint}</small>}</div>; }
export function LocalForm({ fields, action = 'Enregistrer', children }: { fields: Field[]; action?: string; children?: ReactNode }) { return <form className="blade-local-form" onSubmit={e=>e.preventDefault()}><div className="blade-fields">{fields.map(f => <div key={f.label} className={f.full ? 'blade-field-full' : ''}><LocalField {...f} /></div>)}</div>{children}<DisabledAction icon="user" reason="Enregistrement indisponible dans cette phase.">{action}</DisabledAction></form>; }
export function Tabs({ options, value, onChange }: { options: string[]; value: string; onChange: (value: string)=>void }) { return <div className="blade-tabs" role="group" aria-label="Vue">{options.map(o => <BladeButton key={o} className={value === o ? 'active' : ''} aria-pressed={value === o} onClick={()=>onChange(o)}>{o}</BladeButton>)}</div>; }
export function SearchField({ label = 'Rechercher', placeholder = 'Rechercher', defaultValue }: { label?: string; placeholder?: string; defaultValue?: string }) { return <label className="blade-search"><Search size={18}/><input aria-label={label} placeholder={placeholder} type="search" defaultValue={defaultValue} /></label>; }
function PublicMap() {
  const state = usePublicProviders();
  if (state.loading) return <p role="status">Chargement…</p>;
  if (state.error) return <p role="alert">Carte indisponible.</p>;
  return <OpenMap providers={state.data ?? []} />;
}
export function LocalMap({ providers, logos }: { providers?: PublicProvider[]; logos?: Record<string, string> }) {
  return providers ? <OpenMap providers={providers} logos={logos} /> : <PublicMap />;
}
export function KeyValues({ labels }: { labels: string[] }) { return <dl className="blade-key-values">{labels.map(label => <div key={label}><dt>{label}</dt><dd>—</dd></div>)}</dl>; }
export function Calendar({ pro = false, view = 'Mois' }: { pro?: boolean; view?: string }) {
  const [date, setDate] = useState(()=>new Date()); const today = new Date(); const label = date.toLocaleDateString('fr-FR',{month:'long',year:'numeric'}); const days = ['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'];
  return <div className="blade-calendar"><div className="blade-calendar-toolbar"><BladeButton aria-label="Mois précédent" onClick={()=>setDate(new Date(date.getFullYear(),date.getMonth()-1,1))}><ArrowLeft size={18}/></BladeButton><strong>{label}</strong><BladeButton aria-label="Mois suivant" onClick={()=>setDate(new Date(date.getFullYear(),date.getMonth()+1,1))}><ArrowRight size={18}/></BladeButton></div>{view === 'Mois' ? <><div className="blade-calendar-week">{days.map(d=><span key={d}>{d}</span>)}</div><div className={`blade-calendar-grid ${pro ? 'blade-calendar-pro' : ''}`}>{monthCells(date).map((d,i)=><div className={d === today.getDate() && date.getMonth()===today.getMonth() && date.getFullYear()===today.getFullYear() ? 'blade-today' : ''} key={i}>{d && (pro ? <span>{d}</span> : <BladeButton disabled aria-label={`${d} ${label}, aucune disponibilité`}>{d}</BladeButton>)}</div>)}</div></> : <div className="blade-agenda-grid" style={{'--blade-columns':view === 'Semaine' ? 7 : 1} as React.CSSProperties}><div className="blade-agenda-days">{Array.from({length:view === 'Semaine' ? 7 : 1},(_,i)=> { const d = new Date(date); if(view==='Semaine')d.setDate(date.getDate()-((date.getDay()+6)%7)+i);return <span key={i}>{d.toLocaleDateString('fr-FR',{weekday:'short',day:'numeric'})}</span>; })}</div><div className="blade-agenda-empty"><EmptyState title="Aucun rendez-vous" description="Votre agenda est vide." compact /></div></div>}{!pro && <p className="blade-note">Aucune disponibilité ouverte.</p>}</div>;
}
export function StatePreview() { const [state,setState] = useState(''); useEffect(()=> { if (state !== 'loading')return; const timer=setTimeout(()=>setState(''),1200); return ()=>clearTimeout(timer); },[state]); return <details className="blade-state-preview"><summary>États d’affichage</summary><div className="blade-inline"><BladeButton onClick={()=>setState('loading')}><LoaderCircle size={18}/>Chargement d’exemple</BladeButton><BladeButton onClick={()=>setState('unavailable')}><CircleAlert size={18}/>Indisponibilité</BladeButton></div>{state === 'loading' && <p role="status"><LoaderCircle className="blade-spinner" size={18}/>Chargement d’exemple — aucune requête</p>}{state === 'unavailable' && <p role="status">Service non connecté. <BladeButton onClick={()=>setState('')}>Fermer</BladeButton></p>}</details>; }
export { ChevronRight, ArrowRight, Plus, SlidersHorizontal, CalendarDays, CreditCard, MessageSquare, Search, Scissors, MapPin, Check };

function ProviderStatusScreen({ status }: { status: 'pending' | 'suspended' | 'none' }) {
  if (status === 'pending') return <EmptyState icon="user" title="Compte en attente de validation" description="LCS Barber doit valider ton compte prestataire. Tu recevras un email dès qu’il sera activé." action={<BladeButton onClick={() => { void signOutToHome(); }}>Se déconnecter</BladeButton>} />;
  if (status === 'suspended') return <EmptyState icon="user" title="Compte suspendu" description="Ton compte prestataire a été suspendu par LCS Barber. Tu ne peux plus rien modifier et ton profil n’apparaît plus dans la recherche." action={<BladeButton onClick={() => { void signOutToHome(); }}>Se déconnecter</BladeButton>} />;
  return <EmptyState icon="user" title="Aucun compte prestataire" action={<BladeButton variant="default" asChild><Link to="/blade/devenir-pro">Devenir prestataire</Link></BladeButton>} />;
}
