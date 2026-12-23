// Superadmin (LCS Barber only): every provider and client, validation and per-provider options, subscription prices and subscribers.
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BladeButton, EmptyState, Icon, PageHeading, Section, Tabs, ArrowRight } from './common';
import { adminSetProvider, fmtDate, useAdminOverview, useLcsTotals, useSession, useSignupAnswers, type AdminProvider, type SignupAnswers } from './data';
import { isInactive, providerStatusLabel, reminderCooldown } from './provider-admin-model';
import { remindProfile, useIncompleteProfiles, type IncompleteProfile } from './data';
import { AdminLevel } from './level';
import { NotificationsTab } from './notifications-admin';
import { missingProfileLabels } from '../../supabase/functions/_shared/blade-profile-reminder';
import { CompPlan, SubscriptionsTab } from './superadmin-subscriptions';
import { useAdminSubscriptions, type AdminSubscription } from './data';
import { DeleteProvider, DeletionResult } from './superadmin-delete';

const AnswersContext = createContext<SignupAnswers>({});
/** Réponses aux deux questions posées à l'inscription. */
function SignupAnswersView({ id }: { id: string }) {
  const a = useContext(AnswersContext)[id];
  if (!a?.previous_method && !a?.switch_reason) return null;
  return <dl className="blade-note blade-signup-answers">
    {a.previous_method && <><dt>Avant BLADE</dt><dd>{a.previous_method}</dd></>}
    {a.switch_reason && <><dt>Pourquoi changer</dt><dd>{a.switch_reason}</dd></>}
  </dl>;
}

/** Coordonnées données à l'inscription (superadmin seulement). Les pseudos sont validés par le serveur (lettres, chiffres, . et _). */
function ProviderContact({ p }: { p: AdminProvider }) {
  const name = [p.first_name, p.last_name].filter(Boolean).join(' ');
  // Défense en profondeur : on revérifie le format avant de construire un lien.
  const ok = (h?: string | null, snap = false): h is string => !!h && (snap ? /^[A-Za-z0-9._-]{1,30}$/ : /^[A-Za-z0-9._]{1,30}$/).test(h);
  const tel = p.phone?.replace(/[ .-]/g, '') ?? '';
  const socials = [
    ok(p.instagram) && { label: 'Instagram', href: `https://www.instagram.com/${p.instagram}/`, handle: p.instagram },
    ok(p.snapchat, true) && { label: 'Snapchat', href: `https://www.snapchat.com/add/${p.snapchat}`, handle: p.snapchat },
    ok(p.tiktok) && { label: 'TikTok', href: `https://www.tiktok.com/@${p.tiktok}`, handle: p.tiktok },
  ].filter(Boolean) as { label: string; href: string; handle: string }[];
  if (!name && !p.phone && !socials.length) return null;
  return <p className="blade-note blade-provider-contact">
    {name && <span>{name}</span>}
    {p.phone && (/^\+?[0-9]{8,15}$/.test(tel) ? <a className="blade-text-link" href={`tel:${tel}`}>{p.phone}</a> : <span>{p.phone}</span>)}
    {socials.map(s => <a key={s.label} className="blade-text-link" href={s.href} target="_blank" rel="noopener noreferrer">{s.label} @{s.handle}</a>)}
  </p>;
}

const OPTIONS: { key: 'opt_payment_links' | 'opt_auto_emails' | 'opt_searchable'; label: string }[] = [
  { key: 'opt_payment_links', label: 'Acompte par lien (Revolut / Stripe)' },
  { key: 'opt_auto_emails', label: 'Emails automatiques' },
  { key: 'opt_searchable', label: 'Visible dans la recherche' },
];
const day = (iso: string | null) => iso ? fmtDate(iso.slice(0, 10)) : '—';

/** Bouton « Relancer » d'un profil incomplet, partagé par les onglets Prestataires et Profils incomplets. */
function ReminderButton({ p, onDone }: { p: IncompleteProfile; onDone: () => void }) {
  const [busy, setBusy] = useState(false); const [feedback, setFeedback] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);
  const blocked = p.opted_out ? 'Désinscrit' : p.pending ? 'Envoi en attente de confirmation' : reminderCooldown(p.last_sent_at, now);
  async function send() {
    if (!window.confirm(`Envoyer à ${p.name} un e-mail avec les éléments à compléter sur son profil ?`)) return;
    setBusy(true); setFeedback('');
    try { setFeedback(await remindProfile(p.provider_id)); }
    catch { setFeedback('Envoi non confirmé. Vérifie l’historique avant de réessayer.'); }
    finally { setBusy(false); onDone(); }
  }
  return <>
    <BladeButton disabled={busy || !!blocked} onClick={send}>{blocked || (p.last_sent_at ? 'Relancer à nouveau' : 'Relancer')}</BladeButton>
    {feedback && <p role="status" className="blade-note">{feedback}</p>}
  </>;
}

function ProviderRow({ p, onSaved, incomplete, subscription, onPlanSaved, onDelete }: {
  p: AdminProvider; onSaved: () => void; incomplete?: IncompleteProfile;
  subscription?: AdminSubscription; onPlanSaved: () => void; onDelete: () => void;
}) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function save(next: AdminProvider) {
    setBusy(true); setError('');
    try { await adminSetProvider(next, next.status !== p.status); onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Modification refusée'); }
    finally { setBusy(false); }
  }
  const inactive = p.status === 'active' && isInactive(p.last_active_at);
  return <article aria-busy={busy}>
    <div>
      <h3>{p.display_name || p.email || 'Sans nom'}{p.is_self ? ' (toi)' : ''}</h3>
      <p>{p.email ?? '—'}</p>
      <ProviderContact p={p} /><SignupAnswersView id={p.id} />
      <p className="blade-note">Inscrit le {day(p.created_at)} · {p.clients} clients · {p.bookings} rendez-vous · <strong>{p.honored} prestation{p.honored > 1 ? 's' : ''} honorée{p.honored > 1 ? 's' : ''}</strong> · dernière activité {day(p.last_active_at)}{inactive ? ' · inactif depuis plus d’un mois' : ''}</p>
      <p className="blade-note">Liens enregistrés : {p.has_revolut ? 'Revolut' : ''}{p.has_revolut && p.has_stripe_link ? ' + ' : ''}{p.has_stripe_link ? 'Stripe' : ''}{!p.has_revolut && !p.has_stripe_link ? 'aucun' : ''}</p>
    </div>
    <span className="blade-pill">{providerStatusLabel[p.status]}</span>
    <div className="blade-superadmin-options">
      {OPTIONS.map(o => <label key={o.key} className="blade-switch"><input type="checkbox" checked={p[o.key]} disabled={busy} onChange={e => save({ ...p, [o.key]: e.target.checked })}/><span>{o.label}</span></label>)}
      <label className="blade-switch"><input type="checkbox" checked={p.status === 'suspended'} disabled={busy || p.status === 'pending' || p.is_self} onChange={e => save({ ...p, status: e.target.checked ? 'suspended' : 'active' })}/><span>Compte suspendu</span></label>
      {incomplete && <div className="blade-provider-reminder">
        <p className="blade-note"><strong>Profil incomplet :</strong> {missingProfileLabels(incomplete.missing).join(' · ')}. {incomplete.reminder_count} relance{incomplete.reminder_count > 1 ? 's' : ''}{incomplete.last_sent_at ? `, dernière le ${new Date(incomplete.last_sent_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' })}` : ''}.</p>
        <ReminderButton p={incomplete} onDone={onSaved}/>
      </div>}
      <AdminLevel provider={p.id} name={p.display_name ?? 'ce prestataire'}/>
      {p.status === 'pending' && <BladeButton variant="default" disabled={busy} onClick={() => save({ ...p, status: 'active' })}>Valider ce prestataire</BladeButton>}
      {!p.is_self && subscription && <CompPlan s={subscription} onSaved={onPlanSaved}/>}
      {error && <p className="blade-form-error" role="alert">{error}</p>}
      {!p.is_self && <button className="blade-delete-link" disabled={busy} onClick={onDelete}>Supprimer le compte</button>}
    </div>
  </article>;
}

/** Demande d'accès prestataire : valider (accès pro + email) ou refuser (compte bloqué, sans email). */
function RequestCard({ p, onSaved }: { p: AdminProvider; onSaved: () => void }) {
  const [busy, setBusy] = useState(''); const [error, setError] = useState('');
  async function decide(status: 'active' | 'suspended') {
    if (status === 'suspended' && !window.confirm(`Refuser l’accès prestataire de ${p.display_name || p.email} ?`)) return;
    setBusy(status); setError('');
    try { await adminSetProvider({ ...p, status }, status === 'active'); onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Action refusée'); }
    finally { setBusy(''); }
  }
  return <article className="blade-request-card" aria-busy={!!busy}>
    <span className="blade-request-avatar" aria-hidden="true">{(p.display_name || p.email || '?').trim().slice(0, 1).toUpperCase()}</span>
    <div><h3>{p.display_name || 'Sans nom'}</h3><p>{p.email ?? '—'}</p><ProviderContact p={p} /><SignupAnswersView id={p.id} /><small>Demande du {day(p.created_at)}</small></div>
    <div className="blade-request-actions">
      <BladeButton variant="default" disabled={!!busy} onClick={() => decide('active')}>{busy === 'active' ? 'Validation…' : 'Valider l’accès'}</BladeButton>
      <BladeButton disabled={!!busy} onClick={() => decide('suspended')}>Refuser</BladeButton>
    </div>
    {error && <p className="blade-form-error" role="alert">{error}</p>}
  </article>;
}

function Kpi({ icon, value, label, hint }: { icon: string; value: number; label: string; hint: string }) {
  return <article className="blade-kpi"><Icon name={icon} /><strong>{value.toLocaleString('fr-FR')}</strong><span>{label}</span><small>{hint}</small></article>;
}

/** Bandeau du dashboard : demandes prestataires en attente (superadmin seulement). */
export function PendingProvidersBanner() {
  const { ready, isSuperadmin } = useSession();
  const { data } = useAdminOverview(ready && isSuperadmin);
  const n = (data?.providers ?? []).filter(p => p.status === 'pending').length;
  if (!n) return null;
  return <Link to="/blade/pro/superadmin" className="blade-pending-banner"><Icon name="users" /><span><strong>{n} demande{n > 1 ? 's' : ''} prestataire{n > 1 ? 's' : ''} à valider</strong><small>Valide l’accès pour qu’ils puissent utiliser leur espace pro.</small></span><ArrowRight size={18} /></Link>;
}

function IncompleteProfiles() {
  const [refresh, setRefresh] = useState(0);
  const { data, loading, error } = useIncompleteProfiles(refresh);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const blockedOf = (p: IncompleteProfile) => p.opted_out ? 'Désinscrit' : p.pending ? 'Envoi en attente de confirmation' : reminderCooldown(p.last_sent_at, now);
  const sendable = (data ?? []).filter(p => !blockedOf(p));
  const chosen = sendable.filter(p => selected.has(p.provider_id));
  const toggle = (id: string) => setSelected(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  // Envoi un par un, à la suite, avec un compte rendu par prestataire.
  async function send(targets: IncompleteProfile[]) {
    if (!targets.length) return;
    const who = targets.length === 1 ? targets[0].name : `${targets.length} prestataires`;
    if (!window.confirm(`Envoyer à ${who} un e-mail avec les éléments à compléter sur leur profil ?`)) return;
    setBusy(true); setFeedback([]);
    for (const p of targets) {
      let line: string;
      try { line = `${p.name} — ${await remindProfile(p.provider_id)}`; }
      catch { line = `${p.name} — Envoi non confirmé. Vérifie l’historique avant de réessayer.`; }
      setFeedback(prev => [...prev, line]);
    }
    setSelected(new Set()); setRefresh(n => n + 1); setNow(Date.now()); setBusy(false);
  }

  return <Section title="Profils incomplets">
    <p className="blade-note">Coche plusieurs prestataires pour les relancer à la suite. Tu peux relancer la même personne plusieurs fois ; les désinscriptions sont respectées.</p>
    {feedback.length > 0 && <div role="status">{feedback.map(l => <p key={l} className="blade-note">{l}</p>)}</div>}
    {error ? <p role="alert" className="blade-form-error">Impossible de charger les profils. <button className="blade-text-link" onClick={() => setRefresh(n => n + 1)}>Réessayer</button></p>
      : !data || loading ? <p role="status">Chargement…</p>
      : !data.length ? <EmptyState title="Tous les profils actifs sont complets" compact/>
      : <>
        <div className="blade-reminder-bulk">
          <label className="blade-switch"><input type="checkbox" disabled={busy || !sendable.length} checked={!!sendable.length && chosen.length === sendable.length} onChange={e => setSelected(e.target.checked ? new Set(sendable.map(p => p.provider_id)) : new Set())}/><span>Tout sélectionner ({sendable.length} relançable{sendable.length > 1 ? 's' : ''})</span></label>
          <BladeButton variant="default" disabled={busy || !chosen.length} onClick={() => send(chosen)}>{busy ? 'Envoi en cours…' : `Relancer la sélection (${chosen.length})`}</BladeButton>
        </div>
        <div className="blade-provider-list">{data.map(p => {
        const blocked = blockedOf(p);
        return <article key={p.provider_id}>
          <div>
            <label className="blade-switch"><input type="checkbox" disabled={busy || !!blocked} checked={selected.has(p.provider_id)} onChange={() => toggle(p.provider_id)}/><span><strong>{p.name}</strong> · {p.city || 'Ville non renseignée'}</span></label>
            {missingProfileLabels(p.missing).map(label => <p key={label}>{label}</p>)}
            <p className="blade-note">{p.reminder_count} relance{p.reminder_count > 1 ? 's' : ''} · Dernière relance {p.last_sent_at ? 'le ' + new Date(p.last_sent_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }) : 'jamais'}</p>
          </div>
          <BladeButton disabled={busy || !!blocked} onClick={() => send([p])}>{blocked || (p.last_sent_at ? 'Relancer à nouveau' : 'Relancer')}</BladeButton>
        </article>;
      })}</div></>}
  </Section>;
}

/** Fichier principal cité par la page servie : il change à chaque mise en ligne. */
const mainScript = (html: string) => /\/assets\/index-[\w-]+\.js/.exec(html)?.[0];
/** Prévient quand l'onglet est resté ouvert depuis avant une mise en ligne (contrôle au retour sur l'onglet et chaque minute). */
function StaleVersionNotice() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const mine = mainScript(document.documentElement.innerHTML);
    if (!mine || stale) return;
    const check = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch('/blade', { cache: 'no-store' });
        const live = r.ok ? mainScript(await r.text()) : undefined;
        if (live && live !== mine) setStale(true);
      } catch { /* hors ligne : on réessaiera */ }
    };
    void check();
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [stale]);
  if (!stale) return null;
  return <p role="alert" className="blade-delete-warning"><strong>Nouvelle version disponible.</strong> Recharge la page avant de continuer, sinon certaines actions peuvent manquer. <button className="blade-text-link" onClick={() => window.location.reload()}>Recharger</button></p>;
}

export function Superadmin() {
  const { ready, isSuperadmin } = useSession();
  const [refresh, setRefresh] = useState(0); const [tab, setTab] = useState('Prestataires'); const [notifOpened, setNotifOpened] = useState(false); const [query, setQuery] = useState('');
  const { data, loading, error } = useAdminOverview(ready && isSuperadmin, refresh);
  const [planRefresh, setPlanRefresh] = useState(0);
  const reloadPlans = () => setPlanRefresh(n => n + 1);
  const subscriptions = useAdminSubscriptions(ready && isSuperadmin, planRefresh);
  const plans = new Map((subscriptions.data ?? []).map(s => [s.provider_id, s]));
  const selfById = new Map((data?.providers ?? []).map(p => [p.id, p.is_self]));
  const [deleting, setDeleting] = useState('');
  const [deleted, setDeleted] = useState<{ id: string; purged: boolean }[]>([]);
  function afterDelete(purged: boolean) {
    setDeleted(prev => [{ id: deleting, purged }, ...prev]);
    setDeleting(''); setRefresh(n => n + 1); reloadPlans();
  }
  const incomplete = useIncompleteProfiles(refresh, ready && isSuperadmin);
  const incompleteById = new Map((incomplete.data ?? []).map(i => [i.provider_id, i]));
  const { data: lcs } = useLcsTotals(ready && isSuperadmin, refresh);
  const answers = useSignupAnswers(ready && isSuperadmin, refresh).data ?? {};
  const clients = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.clients ?? []).filter(c => !q || `${c.name} ${c.email} ${c.provider_name ?? ''}`.toLowerCase().includes(q));
  }, [data, query]);
  if (!ready) return <p role="status" className="blade-note">Chargement…</p>;
  if (!isSuperadmin) return <><PageHeading pro title="Superadmin"/><EmptyState icon="user" title="Accès réservé au superadmin LCS Barber"/></>;
  const pending = (data?.providers ?? []).filter(p => p.status === 'pending').length;
  return <AnswersContext.Provider value={answers}>
    <StaleVersionNotice/>
    <PageHeading pro title="Superadmin" description="Tous les prestataires et tous les clients de BLADE"/>
    {data && <div className="blade-kpis">
      <Kpi icon="scissors" value={lcs?.bookings ?? data.honored_total} label="Prestations" hint={lcs ? `${data.honored_total} honorées · ${lcs.pending} en attente` : 'Terminées, ou confirmées et passées'} />
      <Kpi icon="users" value={lcs?.clients ?? data.honored_clients} label="Clients" hint={lcs ? `Comme LCS Barber · ${lcs.revenue.toLocaleString('fr-FR')} € de CA` : 'Au moins une prestation honorée'} />
      <Kpi icon="user" value={data.providers.filter(p => p.status === 'active').length} label="Prestataires actifs" hint={`${data.providers.length} au total`} />
      <Kpi icon="bell" value={pending} label="Demandes à valider" hint="Accès prestataire" />
    </div>}
    {data && <Section title="Demandes d’accès prestataire" action={pending ? <span className="blade-pill">{pending} en attente</span> : undefined}>
      {pending
        ? <div className="blade-requests">{data.providers.filter(p => p.status === 'pending').map(p => <RequestCard key={p.id} p={p} onSaved={() => setRefresh(n => n + 1)} />)}</div>
        : <p className="blade-note">Aucune demande en attente. Tu reçois un email dès qu’une personne demande un accès prestataire depuis « Devenir pro ».</p>}
    </Section>}
    <Tabs options={['Prestataires', 'Profils incomplets', 'Clients', 'Abonnements', 'Notifications']} value={tab} onChange={t => { setTab(t); if (t === 'Notifications') setNotifOpened(true); }}/>
    {/* Reste monté : le brouillon et l'envoi en cours survivent au changement d'onglet. */}
    {notifOpened && <div hidden={tab !== 'Notifications'}><NotificationsTab /></div>}
    {deleting && <DeleteProvider id={deleting} onClose={() => setDeleting('')} onDeleted={afterDelete}/>}
    {deleted.map(result => <DeletionResult key={result.id} {...result}/>)}
    {tab === 'Notifications' ? null :
    tab === 'Profils incomplets' ? <IncompleteProfiles /> :
    tab === 'Abonnements' ? <SubscriptionsTab subscriptions={subscriptions} selfById={selfById} onSaved={reloadPlans}/> : loading ? <p role="status" className="blade-note">Chargement…</p> : error ? <p role="alert" className="blade-form-error">Impossible de charger : {error}</p> : !data ? null : tab === 'Prestataires'
      ? <Section title={`Prestataires (${data.providers.length})`} action={pending ? <span className="blade-pill">{pending} à valider</span> : undefined}>
          {subscriptions.error && <p role="alert">Plans indisponibles. <button className="blade-text-link" onClick={reloadPlans}>Réessayer</button></p>}
          {data.providers.length ? <div className="blade-provider-list">{data.providers.map(p => <ProviderRow key={p.id} p={p} incomplete={incompleteById.get(p.id)} onSaved={() => setRefresh(n => n + 1)}
            subscription={plans.get(p.id)} onPlanSaved={reloadPlans} onDelete={() => setDeleting(p.id)}/>)}</div> : <EmptyState title="Aucun prestataire" compact/>}
        </Section>
      : <Section title={`Clients (${data.clients.length})`}>
          <p className="blade-note">{data.unattributed_clients} clients et {data.unattributed_bookings} rendez-vous de LCS Barber ne sont pas encore rattachés à un prestataire BLADE.</p>
          <label className="blade-field"><span>Rechercher</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Nom, email ou prestataire"/></label>
          {clients.length ? <div className="blade-live-table" role="table">
            <div role="row" className="blade-live-row blade-live-head">{['Client', 'Email', 'Téléphone', 'Prestataire', 'Prestations honorées'].map(c => <span role="columnheader" key={c}>{c}</span>)}</div>
            {clients.map(c => <div role="row" className="blade-live-row" key={c.id}><span role="cell" data-label="Client">{c.name}</span><span role="cell" data-label="Email">{c.email}</span><span role="cell" data-label="Téléphone">{c.phone ?? '—'}</span><span role="cell" data-label="Prestataire">{c.provider_name ?? 'LCS Barber (non rattaché)'}</span><span role="cell" data-label="Prestations honorées">{c.honored}</span></div>)}
          </div> : <EmptyState title="Aucun client" compact/>}
        </Section>}
  </AnswersContext.Provider>;
}
