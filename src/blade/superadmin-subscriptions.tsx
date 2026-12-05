// Onglet « Abonnements » du superadmin : grille de prix Pro / Premium (table blade_plan_prices, écrite seulement par
// la RPC blade_admin_set_plan_prices) et liste des prestataires avec leur plan (RPC blade_admin_subscriptions).
// Stripe n'est pas appelé ici : la fonction blade-subscription crée le nouveau prix au prochain paiement, et les
// abonnements déjà en cours gardent leur ancien prix.
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { BladeButton, EmptyState, Section } from './common';
import { formatEuros, parseEurosToCents, planPricesError, usePlanPrices, yearlyDiscount, type Billing, type PaidPlan, type PlanPrices } from './plan-prices';

type Plan = 'free' | 'pro' | 'premium';
type AdminSubscription = {
  provider_id: string; display_name: string | null; provider_status: string; stored_plan: Plan; effective_plan: Plan;
  status: string; current_period_end: string | null; cancel_at_period_end: boolean; comp_plan: Plan | null; comp_until: string | null; has_stripe: boolean;
};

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

function useAdminSubscriptions() {
  const [data, setData] = useState<AdminSubscription[] | null>(null); const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void Promise.resolve(supabase.rpc('blade_admin_subscriptions' as never)).then(({ data: rows, error: rpcError }) => {
      if (!alive) return;
      if (rpcError) setError(errorText(rpcError)); else setData(Array.isArray(rows) ? rows as AdminSubscription[] : []);
    }).catch(e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, []);
  return { data, error };
}

function planDetail(s: AdminSubscription) {
  if (s.status !== 'none' && s.has_stripe) {
    const end = s.current_period_end ? (s.cancel_at_period_end ? `se termine le ${day(s.current_period_end)}` : `renouvellement le ${day(s.current_period_end)}`) : '';
    return [`${PLAN_NAMES[s.stored_plan]} · ${STATUS[s.status] ?? s.status}`, end].filter(Boolean).join(' · ');
  }
  if (s.comp_plan && s.comp_plan !== 'free' && s.comp_until && new Date(s.comp_until).getTime() > Date.now()) return `${PLAN_NAMES[s.comp_plan]} offert jusqu’au ${day(s.comp_until)}`;
  return 'Sans abonnement';
}

function SubscriberList() {
  const { data, error } = useAdminSubscriptions();
  if (error) return <Section title="Abonnés"><p role="alert" className="blade-form-error">Impossible de charger les abonnements : {error}</p></Section>;
  if (!data) return <Section title="Abonnés"><p role="status" className="blade-note">Chargement…</p></Section>;
  const count = (p: Plan) => data.filter(s => s.effective_plan === p).length;
  const paying = data.filter(s => s.has_stripe && ['active', 'trialing', 'past_due'].includes(s.status)).length;
  return <Section title={`Abonnés (${paying} payant${paying > 1 ? 's' : ''})`}>
    <p className="blade-note">Plan en vigueur : {count('premium')} Premium, {count('pro')} Pro, {count('free')} Découverte. Le compte superadmin compte comme Premium sans payer. Les montants et les factures se consultent dans Stripe.</p>
    {data.length ? <div className="blade-live-table" role="table">
      <div role="row" className="blade-live-row blade-live-head">{['Prestataire', 'Plan en vigueur', 'Abonnement'].map(c => <span role="columnheader" key={c}>{c}</span>)}</div>
      {data.map(s => <div role="row" className="blade-live-row" key={s.provider_id}>
        <span role="cell" data-label="Prestataire">{s.display_name || 'Sans nom'}{s.provider_status !== 'active' ? ` (${s.provider_status === 'pending' ? 'en attente' : 'suspendu'})` : ''}</span>
        <span role="cell" data-label="Plan en vigueur">{PLAN_NAMES[s.effective_plan] ?? s.effective_plan}</span>
        <span role="cell" data-label="Abonnement">{planDetail(s)}</span>
      </div>)}
    </div> : <EmptyState title="Aucun prestataire" compact/>}
  </Section>;
}

export function SubscriptionsTab() {
  return <><PriceForm /><SubscriberList /></>;
}
