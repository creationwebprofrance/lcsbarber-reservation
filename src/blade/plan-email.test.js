import { expect, test } from 'bun:test';
import { offerChange, paidChange, planEmail } from '../../supabase/functions/_shared/blade-plan-email.ts';

const now = Date.parse('2026-12-22T12:00:00Z');
const until = '2027-03-22T22:59:59Z';
test('plan offert : immédiat, après abonnement, sans limite, retiré ou expiré', () => {
  expect(offerChange({ status: 'none', comp_plan: 'premium', comp_until: until }, 'premium', now)).toEqual({ kind: 'offered', plan: 'premium', until });
  expect(offerChange({ plan: 'pro', status: 'active', comp_plan: 'premium', comp_until: null }, 'pro', now)).toEqual({ kind: 'offered_later', plan: 'premium', until: null });
  expect(offerChange({ status: 'none', comp_plan: null }, 'free', now)).toEqual({ kind: 'removed', plan: 'free' });
  expect(offerChange({ status: 'none', comp_plan: 'pro', comp_until: '2026-12-01T00:00:00Z' }, 'free', now).kind).toBe('removed');
});
test('plan payé : un e-mail seulement quand le plan change', () => {
  const pro = { plan: 'pro', status: 'active' };
  expect(paidChange(null, pro, 'pro')).toEqual({ kind: 'paid', plan: 'pro' });
  expect(paidChange(pro, { plan: 'pro', status: 'past_due' }, 'pro')).toBe(null);
  expect(paidChange(pro, { plan: 'premium', status: 'active' }, 'premium')).toEqual({ kind: 'paid', plan: 'premium' });
  expect(paidChange(pro, { plan: 'pro', status: 'canceled' }, 'free')).toEqual({ kind: 'ended', plan: 'free' });
  expect(paidChange(null, { plan: 'pro', status: 'incomplete' }, 'free')).toBe(null);
});
test('contenu : sujet, date de Paris, sans limite', () => {
  const dated = planEmail({ name: ' Léa ', kind: 'offered', plan: 'premium', until });
  expect(dated.subject).toBe('BLADE — Le plan Premium t’est offert');
  expect(dated.name).toBe('Léa');
  expect(dated.rows).toEqual([['Plan', 'Premium'], ['Prix', 'Offert'], ['Valable', 'jusqu’au 22 mars 2027']]);
  expect(planEmail({ name: null, kind: 'offered', plan: 'pro', until: null }).rows[2][1]).toBe('sans limite de date');
});
