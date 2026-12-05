// Prix des abonnements prestataires BLADE, réglés par le superadmin (onglet Abonnements) dans la table
// blade_plan_prices et lus par la RPC publique blade_plan_prices. La fonction blade-subscription lit la même
// source au moment du paiement. En cas d'échec de lecture, la grille de secours ci-dessous s'affiche (la même
// que dans supabase/functions/blade-subscription/index.ts). Fonctions pures, testées dans plan-prices-model.test.js.

export type PaidPlan = 'pro' | 'premium';
export type Billing = 'month' | 'year';
export type PlanPrices = Record<PaidPlan, Record<Billing, number>>;

export const DEFAULT_PLAN_PRICES: PlanPrices = { pro: { month: 1990, year: 21490 }, premium: { month: 3990, year: 43090 } };
export const PRICE_MIN_CENTS = 100;
export const PRICE_MAX_CENTS = 100000;

const validCents = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= PRICE_MIN_CENTS && (v as number) <= PRICE_MAX_CENTS;

/** Garde les valeurs valides reçues du serveur, et la grille de secours pour le reste. */
export function normalizePlanPrices(data: unknown): PlanPrices {
  const d = (data ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const out: PlanPrices = { pro: { ...DEFAULT_PLAN_PRICES.pro }, premium: { ...DEFAULT_PLAN_PRICES.premium } };
  for (const plan of ['pro', 'premium'] as PaidPlan[]) {
    const m = d[plan]?.month, y = d[plan]?.year;
    if (validCents(m) && validCents(y)) out[plan] = { month: m, year: y };
  }
  return out;
}

/** 1990 → « 19,90 € » (fr, es) ou « €19.90 » (en). */
export function formatEuros(cents: number, lang: 'fr' | 'en' | 'es' = 'fr'): string {
  const locale = lang === 'en' ? 'en-IE' : lang === 'es' ? 'es-ES' : 'fr-FR';
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100).replace(/ | /g, ' ');
}

/** Prix mensuel équivalent d'un abonnement annuel, arrondi au centime (214,90 € → 17,91 €). */
export const yearlyPerMonth = (yearCents: number) => Math.round(yearCents / 12);

/** « 19,90 », « 19.9 » ou « 19 » → 1990 ; null si la saisie n'est pas un montant en euros (2 décimales au plus). */
export function parseEurosToCents(text: string): number | null {
  const t = text.trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  const [units, dec = ''] = t.split('.');
  return Number(units) * 100 + Number(dec.padEnd(2, '0'));
}

/** Les règles de blade_admin_set_plan_prices, vérifiées avant l'envoi pour un message immédiat. Le serveur les revérifie. */
export function planPricesError(p: PlanPrices): string | null {
  const all = [p.pro.month, p.pro.year, p.premium.month, p.premium.year];
  if (all.some(v => !validCents(v))) return 'Chaque montant doit être compris entre 1,00 € et 1 000,00 €.';
  if (p.pro.year >= 12 * p.pro.month) return 'Le prix annuel Pro doit être inférieur à 12 fois le prix mensuel Pro.';
  if (p.premium.year >= 12 * p.premium.month) return 'Le prix annuel Premium doit être inférieur à 12 fois le prix mensuel Premium.';
  if (p.premium.month <= p.pro.month) return 'Le prix mensuel Premium doit être supérieur au prix mensuel Pro.';
  if (p.premium.year <= p.pro.year) return 'Le prix annuel Premium doit être supérieur au prix annuel Pro.';
  return null;
}

/** Remise de l'annuel par rapport à 12 mensualités, en pour cent arrondi (21490 / 1990 → 10). */
export const yearlyDiscount = (p: Record<Billing, number>) => Math.round((1 - p.year / (12 * p.month)) * 100);
