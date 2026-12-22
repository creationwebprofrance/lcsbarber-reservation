// Contenu (sans envoi) de l'e-mail envoyé au prestataire quand son plan change : offert ou retiré par le superadmin, payé ou terminé côté Stripe.

export type PlanId = 'free' | 'pro' | 'premium';
type PlanChange = {
  name: string | null;
  /** offered : offert, actif tout de suite. offered_later : offert, après l'abonnement payant. */
  kind: 'offered' | 'offered_later' | 'removed' | 'paid' | 'ended';
  /** Plan offert ou payé ; pour removed et ended, le plan en vigueur après le changement. */
  plan: PlanId;
  /** Fin de l'offre, null = sans limite. */
  until?: string | null;
};
export const PLAN_NAMES: Record<PlanId, string> = { free: 'Découverte', pro: 'Pro', premium: 'Premium' };
const LIVE = ['trialing', 'active', 'past_due'];
type SubState = { plan?: string | null; status?: string | null } | null | undefined;

const asPlan = (v: unknown): PlanId => v === 'pro' || v === 'premium' ? v : 'free';
export const paidPlan = (s: SubState): PlanId => s && LIVE.includes(s.status ?? '') ? asPlan(s.plan) : 'free';

/** E-mail à envoyer après une modification du plan offert, d'après l'état lu en base. */
export function offerChange(sub: { plan?: string | null; status?: string | null; comp_plan?: string | null; comp_until?: string | null } | null, effective: unknown, now = Date.now()): Omit<PlanChange, 'name'> {
  const offered = asPlan(sub?.comp_plan);
  const until = sub?.comp_until ?? null;
  if (offered === 'free' || (until && new Date(until).getTime() <= now)) return { kind: 'removed', plan: asPlan(effective) };
  return { kind: paidPlan(sub) === 'free' ? 'offered' : 'offered_later', plan: offered, until };
}

/** Changement du plan payé entre deux états Stripe, ou null si rien n'a changé pour le prestataire. */
export function paidChange(before: SubState, after: SubState, effective: unknown): Omit<PlanChange, 'name'> | null {
  const from = paidPlan(before), to = paidPlan(after);
  if (from === to) return null;
  return to === 'free' ? { kind: 'ended', plan: asPlan(effective) } : { kind: 'paid', plan: to };
}

/** body est du HTML fixe ; name est brut et doit être échappé à l'envoi (sendPlanEmail). */
export function planEmail(c: PlanChange) {
  const plan = PLAN_NAMES[c.plan];
  const end = c.until ? new Date(c.until).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' }) : null;
  const text = {
    offered: { title: `Le plan ${plan} t’est offert`, body: `L’équipe BLADE t’offre le plan <b>${plan}</b>. Il est actif dès maintenant et tu n’as rien à payer.` },
    offered_later: { title: `Le plan ${plan} t’est offert`, body: `L’équipe BLADE t’offre le plan <b>${plan}</b>. Il prendra le relais à la fin de ton abonnement payant, si l’offre est encore valable. Ton abonnement actuel continue normalement.` },
    removed: { title: 'Ton plan offert est terminé', body: `Le plan offert par l’équipe BLADE n’est plus actif. Tu es maintenant sur le plan <b>${plan}</b>.` },
    paid: { title: `Tu es sur le plan ${plan}`, body: `Ton abonnement BLADE <b>${plan}</b> est actif. Merci pour ta confiance.` },
    ended: { title: 'Ton abonnement est terminé', body: `Ton abonnement payant BLADE n’est plus actif. Tu es maintenant sur le plan <b>${plan}</b>.` },
  }[c.kind];
  const rows: [string, string][] = [['Plan', plan]];
  if (c.kind === 'offered' || c.kind === 'offered_later') rows.push(['Prix', 'Offert'], ['Valable', end ? `jusqu’au ${end}` : 'sans limite de date']);
  return { subject: `BLADE — ${text.title}`, name: c.name?.trim() ?? '', title: text.title, body: text.body, rows };
}
