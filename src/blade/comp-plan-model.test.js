import { expect, test } from 'bun:test';
import { compUntil, firstOfferDate, compLabel, stripeFirst } from './comp-plan-model';

test('fin de mois, année bissextile et changement d’année', () => {
  const now = new Date('2024-01-30T23:15Z'); // déjà le 31 à Paris
  expect(compUntil('1', '', now)).toBe('2024-02-29T22:59:59.999Z');
  expect(compUntil('3', '', now)).toBe('2024-04-30T21:59:59.999Z');
  expect(compUntil('6', '', now)).toBe('2024-07-31T21:59:59.999Z');
  expect(compUntil('12', '', new Date('2024-02-29T12:00Z'))).toBe('2025-02-28T22:59:59.999Z');
});

test('la date doit exister et être strictement future selon le calendrier parisien', () => {
  const now = new Date('2026-03-27T23:15Z');
  expect(firstOfferDate(now)).toBe('2026-03-29');
  for (const date of ['', '2026-03-27', '2026-03-28', '2026-04-31', '2026-13-01', '2027-02-29', '2027-1-2']) {
    expect(() => compUntil('date', date, now)).toThrow();
  }
  expect(compUntil('date', '2026-03-29', now)).toBe('2026-03-29T21:59:59.999Z');
  expect(compUntil('date', '2026-10-25', now)).toBe('2026-10-25T22:59:59.999Z');
});

test('offre sans limite et priorité Stripe', () => {
  expect(compUntil('unlimited', '', new Date(0))).toBeNull();
  expect(compLabel('Premium', null)).toBe('Premium offert sans limite de date');
  expect(compLabel('Pro', '2026-03-28T23:10:00Z')).toContain('29 mars 2026');
  expect(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'canceled', 'none'].map(stripeFirst))
    .toEqual([true, true, true, false, false, false, false]);
});
