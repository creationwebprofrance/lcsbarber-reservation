// Onglet « Abonnements » du superadmin : grille de prix Pro / Premium (table blade_plan_prices, écrite seulement par
// la RPC blade_admin_set_plan_prices) et liste des prestataires avec leur plan (RPC blade_admin_subscriptions).
// Stripe n'est pas appelé ici : la fonction blade-subscription crée le nouveau prix au prochain paiement, et les
// abonnements déjà en cours gardent leur ancien prix.
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { BladeButton, EmptyState, Section } from './common';
import { formatEuros, parseEurosToCents, planPricesError, usePlanPrices, yearlyDiscount, type Billing, type PaidPlan, type PlanPrices } from './plan-prices';

import { adminSetCompPlan, notifyPlanChange, type AdminSubscription, type useAdminSubscriptions } from './data';
import { compLabel, compUntil, DURATIONS, firstOfferDate, stripeFirst, type Duration } from './comp-plan-model';
import { parisClock } from '../../supabase/functions/_shared/blade-booking-rules';

type Plan = AdminSubscription['effective_plan'];

const PLAN_NAMES: Record<Plan, string> = { free: 'Découverte', pro: 'Pro', premium: 'Premium' };
const STATUS: Record<string, string> = { active: 'Actif', trialing: 'Essai', past_due: 'Paiement en retard', canceled: 'Résilié', incomplete: 'Paiement à finir', incomplete_expired: 'Paiement abandonné', unpaid: 'Impayé', none: 'Aucun' };
const FIELDS: { plan: PaidPlan; billing: Billing; label: string }[] = [
  { plan: 'pro', billing: 'month', label: 'Pro, par mois' }, { plan: 'pro', billing: 'year', label: 'Pro, par an' },
  { plan: 'premium', billing: 'month', label: 'Premium, par mois' }, { plan: 'premium', billing: 'year', label: 'Premium, par an' },
];
const toText = (p: PlanPrices) => Object.fromEntries(FIELDS.map(f => [`${f.plan}.${f.billing}`, (p[f.plan][f.billing] / 100).toFixed(2).replace('.', ',')]));
const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';

function errorText(e: unknown) {
  const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '';
  if (code === 'PGRST202') return 'Cette fonction n’est pas encore installée sur la base (migration prix-abonnements à appliquer).';
  if (code === '42501') return 'Réservé au superadmin.';
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : 'Modification refusée';
}

function PriceForm() {
  const [refresh, setRefresh] = useState(0);
  const prices = usePlanPrices(refresh);
  const [text, setText] = useState<Record<string, string>>(() => toText(prices));
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  useEffect(() => { setText(toText(prices)); }, [prices]);

  const parsed = Object.fromEntries(FIELDS.map(f => [`${f.plan}.${f.billing}`, parseEurosToCents(text[`${f.plan}.${f.billing}`] ?? '')]));
  const complete = Object.values(parsed).every(v => v !== null);
  const next: PlanPrices | null = complete ? {
    pro: { month: parsed['pro.month']!, year: parsed['pro.year']! },
    premium: { month: parsed['premium.month']!, year: parsed['premium.year']! },
  } : null;
  const changed = !!next && FIELDS.some(f => next[f.plan][f.billing] !== prices[f.plan][f.billing]);
  const problem = !complete ? 'Écris chaque prix en euros, par exemple 19,90.' : planPricesError(next!);

  async function save() {
    if (!next || problem) return;
    const lines = FIELDS.map(f => `${f.label} : ${formatEuros(next[f.plan][f.billing])}`).join('\n');
    if (!window.confirm(`Appliquer ces prix aux nouveaux abonnements ?\n\n${lines}\n\nLes abonnements déjà en cours gardent leur prix actuel.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const { error: rpcError } = await supabase.rpc('blade_admin_set_plan_prices' as never, {
        p_pro_month: next.pro.month, p_pro_year: next.pro.year, p_premium_month: next.premium.month, p_premium_year: next.premium.year,
      } as never);
      if (rpcError) throw rpcError;
      setMessage('Prix enregistrés. Ils s’affichent sur la page Tarifs et s’appliquent au prochain abonnement payé.');
      setRefresh(n => n + 1);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  return <Section title="Prix des abonnements">
    <p className="blade-note">Les prix sont en euros TTC (TVA non applicable). Un changement s’applique aux nouveaux abonnements : Stripe crée le nouveau prix au prochain paiement, et les prestataires déjà abonnés gardent le leur.</p>
    <div className="blade-fields">
      {FIELDS.map(f => {
        const key = `${f.plan}.${f.billing}`;
        return <label key={key} className="blade-field"><span>{f.label} (€)</span>
          <input inputMode="decimal" value={text[key] ?? ''} disabled={busy} onChange={e => { setText(t => ({ ...t, [key]: e.target.value })); setMessage(''); }} aria-invalid={parsed[key] === null}/>
        </label>;
      })}
    </div>
    {next && !problem && <p className="blade-note">Remise de l’annuel : Pro {yearlyDiscount(next.pro)} %, Premium {yearlyDiscount(next.premium)} %.</p>}
    {changed && problem && <p className="blade-form-error" role="alert">{problem}</p>}
    {error && <p className="blade-form-error" role="alert">{error}</p>}
    {message && <p className="blade-note" role="status">{message}</p>}
    <BladeButton variant="default" disabled={busy || !changed || !!problem} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer les prix'}</BladeButton>
  </Section>;
}

function currentOffer(s: AdminSubscription) {
  if (!s.comp_plan) return '';
  const label = compLabel(PLAN_NAMES[s.comp_plan], s.comp_until);
  return s.comp_until && Date.parse(s.comp_until) <= Date.now() ? `${label} (expiré)` : label;
}

export function CompPlan({ s, onSaved, showStatus = true }: { s: AdminSubscription; onSaved: () => void; showStatus?: boolean }) {
  const [plan, setPlan] = useState<PaidPlan | ''>(s.comp_plan ?? '');
  const [duration, setDuration] = useState<Duration>(!s.comp_plan ? '1' : s.comp_until ? 'date' : 'unlimited');
  const [date, setDate] = useState(() => s.comp_until ? parisClock(new Date(s.comp_until)).date : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function save(next: PaidPlan | '') {
    if (busy || (!next && (!s.comp_plan || !window.confirm('Retirer le plan offert de ce prestataire ?')))) return;
    setError(''); setMessage('');
    let until: string | null;
    try { until = next ? compUntil(duration, date, new Date()) : null; }
    catch { setError('Choisis une date après aujourd’hui, heure de Paris.'); return; }
    setBusy(true);
    try {
      await adminSetCompPlan(s.provider_id, next || null, until);
      setPlan(next);
      // Rien de nouveau pour le prestataire : pas d'e-mail.
      const same = (next || null) === s.comp_plan && (until ? Date.parse(until) : 0) === (s.comp_until ? Date.parse(s.comp_until) : 0);
      const sent = !same && await notifyPlanChange(s.provider_id);
      setMessage(`${next ? 'Plan offert enregistré.' : 'Plan offert retiré.'} ${same ? 'Aucun changement, pas d’e-mail.' : sent ? 'E-mail envoyé au prestataire.' : 'L’e-mail au prestataire n’est pas parti.'}`);
      onSaved();
    } catch { setError('Impossible de modifier le plan offert. Réessaie après actualisation.'); }
    finally { setBusy(false); }
  }

  // Rattrapage : le serveur n'envoie qu'un e-mail par modification enregistrée, un second clic ne crée pas de doublon.
  async function remind() {
    if (busy || !window.confirm('Envoyer au prestataire l’e-mail qui annonce son plan offert ?')) return;
    setBusy(true); setError(''); setMessage('');
    const sent = await notifyPlanChange(s.provider_id);
    setMessage(sent ? 'E-mail envoyé au prestataire.' : 'E-mail non envoyé : il est déjà parti pour cette modification, ou l’envoi a échoué.');
    setBusy(false);
  }

  return <details className="blade-comp">
    <summary>{showStatus ? `Plan offert · ${currentOffer(s) || 'Aucun'}` : 'Modifier le plan offert'}</summary>
    <form onSubmit={e => { e.preventDefault(); void save(plan); }} onChange={() => { setMessage(''); setError(''); }}>
      {stripeFirst(s.status) && <p className="blade-note">Stripe reste prioritaire. Le plan offert s’appliquera à la fin de l’abonnement payant, si l’offre est encore valable. La durée commence aujourd’hui.</p>}
      <label className="blade-field"><span>Plan</span>
        <select disabled={busy} value={plan} onChange={e => setPlan(e.target.value as PaidPlan | '')}>
          <option value="">Aucun</option><option value="pro">Pro</option><option value="premium">Premium</option>
        </select>
      </label>
      {plan && <>
        <label className="blade-field"><span>Durée</span>
          <select disabled={busy} value={duration} onChange={e => setDuration(e.target.value as Duration)}>
            {Object.entries(DURATIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {duration === 'date' && <label className="blade-field"><span>Dernier jour inclus (heure de Paris)</span>
          <input type="date" disabled={busy} required min={firstOfferDate(new Date())} value={date} onChange={e => setDate(e.target.value)}/>
        </label>}
      </>}
      <div className="blade-inline">
        <BladeButton type="submit" variant="default" disabled={busy || (!plan && !s.comp_plan)}>{busy ? 'Enregistrement…' : 'Enregistrer'}</BladeButton>
        {s.comp_plan && <BladeButton type="button" disabled={busy} onClick={() => save('')}>Retirer</BladeButton>}
        {currentOffer(s) && <BladeButton type="button" disabled={busy} onClick={remind}>Prévenir par e-mail</BladeButton>}
      </div>
      <p className="blade-note">Le prestataire est prévenu par e-mail à chaque changement.</p>
      {error && <p className="blade-form-error" role="alert">{error}</p>}
      {message && <p className="blade-note" role="status">{message}</p>}
    </form>
  </details>;
}

function offerApplies(s: AdminSubscription) {
  return !stripeFirst(s.status) && !!s.comp_plan && (!s.comp_until || Date.parse(s.comp_until) > Date.now());
}

function planDetail(s: AdminSubscription) {
  if (offerApplies(s)) return currentOffer(s);
  if (s.status !== 'none' && s.has_stripe) {
    const end = s.current_period_end ? (s.cancel_at_period_end ? `se termine le ${day(s.current_period_end)}` : `renouvellement le ${day(s.current_period_end)}`) : '';
    return [`${PLAN_NAMES[s.stored_plan]} · ${STATUS[s.status] ?? s.status}`, end].filter(Boolean).join(' · ');
  }
  return 'Sans abonnement';
}

type SubscribersProps = { subscriptions: ReturnType<typeof useAdminSubscriptions>; selfById: Map<string, boolean>; onSaved: () => void };
function SubscriberList({ subscriptions: { data, error }, selfById, onSaved }: SubscribersProps) {
  if (error) return <Section title="Abonnés"><p role="alert" className="blade-form-error">Impossible de charger les abonnements. <button className="blade-text-link" onClick={onSaved}>Réessayer</button></p></Section>;
  if (!data) return <Section title="Abonnés"><p role="status" className="blade-note">Chargement…</p></Section>;
  const count = (p: Plan) => data.filter(s => s.effective_plan === p).length;
  const paying = data.filter(s => s.has_stripe && stripeFirst(s.status)).length;
  return <Section title={`Abonnés (${paying} payant${paying > 1 ? 's' : ''})`}>
    <p className="blade-note">Plan en vigueur : {count('premium')} Premium, {count('pro')} Pro, {count('free')} Découverte. Le compte superadmin compte comme Premium sans payer. Les montants et les factures se consultent dans Stripe.</p>
    {data.length ? <div className="blade-live-table" role="table">
      <div role="row" className="blade-live-row blade-live-head">{['Prestataire', 'Plan en vigueur', 'Abonnement'].map(c => <span role="columnheader" key={c}>{c}</span>)}</div>
      {data.map(s => <div role="row" className="blade-live-row" key={s.provider_id}>
        <span role="cell" data-label="Prestataire">{s.display_name || 'Sans nom'}{s.provider_status !== 'active' ? ` (${s.provider_status === 'pending' ? 'en attente' : 'suspendu'})` : ''}</span>
        <span role="cell" data-label="Plan en vigueur">{PLAN_NAMES[s.effective_plan] ?? s.effective_plan}</span>
        <div role="cell"><span>{selfById.get(s.provider_id) ? 'Superadmin · Premium inclus' : planDetail(s)}</span>
          {selfById.get(s.provider_id) === false && <CompPlan s={s} onSaved={onSaved} showStatus={!offerApplies(s)}/>}
        </div>
      </div>)}
    </div> : <EmptyState title="Aucun prestataire" compact/>}
  </Section>;
}

export function SubscriptionsTab(props: SubscribersProps) {
  return <><PriceForm /><SubscriberList {...props} /></>;
}
