import { describe, expect, test } from 'bun:test';
import { DEFAULT_PLAN_PRICES, formatEuros, normalizePlanPrices, parseEurosToCents, planPricesError, yearlyDiscount, yearlyPerMonth } from './plan-prices-model';

describe('prix des abonnements', () => {
  test('la grille de secours respecte les règles du serveur', () => {
    expect(planPricesError(DEFAULT_PLAN_PRICES)).toBeNull();
    expect(yearlyDiscount(DEFAULT_PLAN_PRICES.pro)).toBe(10);
    expect(yearlyDiscount(DEFAULT_PLAN_PRICES.premium)).toBe(10);
  });

  test('normalise la réponse du serveur et garde le secours pour un plan invalide', () => {
    const p = normalizePlanPrices({ pro: { month: 2490, year: 26890 }, premium: { month: 'x', year: 43090 } });
    expect(p.pro).toEqual({ month: 2490, year: 26890 });
    expect(p.premium).toEqual(DEFAULT_PLAN_PRICES.premium);
    expect(normalizePlanPrices(null)).toEqual(DEFAULT_PLAN_PRICES);
    expect(normalizePlanPrices({ pro: { month: 50, year: 21490 } }).pro).toEqual(DEFAULT_PLAN_PRICES.pro);
  });

  test('affiche les euros selon la langue', () => {
    expect(formatEuros(1990)).toBe('19,90 €');
    expect(formatEuros(1990, 'en')).toBe('€19.90');
    expect(formatEuros(21490, 'es')).toBe('214,90 €');
    expect(yearlyPerMonth(21490)).toBe(1791);
    expect(yearlyPerMonth(43090)).toBe(3591);
  });

  test('lit une saisie en euros', () => {
    expect(parseEurosToCents('19,90')).toBe(1990);
    expect(parseEurosToCents(' 19.9 € ')).toBe(1990);
    expect(parseEurosToCents('20')).toBe(2000);
    expect(parseEurosToCents('19,999')).toBeNull();
    expect(parseEurosToCents('-5')).toBeNull();
    expect(parseEurosToCents('')).toBeNull();
    expect(parseEurosToCents('abc')).toBeNull();
  });

  test('refuse les grilles incohérentes comme le serveur', () => {
    const base = { pro: { ...DEFAULT_PLAN_PRICES.pro }, premium: { ...DEFAULT_PLAN_PRICES.premium } };
    expect(planPricesError({ ...base, pro: { month: 1990, year: 23880 } })).toContain('annuel Pro');
    expect(planPricesError({ ...base, premium: { month: 1990, year: 21500 } })).toContain('mensuel Premium');
    expect(planPricesError({ ...base, premium: { month: 3990, year: 21490 } })).toContain('annuel Premium');
    expect(planPricesError({ ...base, pro: { month: 50, year: 500 } })).toContain('entre 1,00 €');
  });
});

describe('description de la page Tarifs', () => {
  test('suit la grille de prix', async () => {
    const { metaFor, pricingDescription } = await import('./seo.ts');
    expect(metaFor('/blade/tarifs').description).toContain('Pro à 19,90 €/mois');
    expect(metaFor('/blade/tarifs').description).toContain('10 % de réduction en annuel');
    const p = { pro: { month: 2490, year: 26890 }, premium: { month: 4490, year: 48490 } };
    expect(metaFor('/blade/tarifs', p).description).toContain('Pro à 24,90 €/mois');
    expect(pricingDescription(p)).toContain('Premium à 44,90 €/mois');
  });
});
