import { test, expect } from 'bun:test';
import { reminderCooldown } from './provider-admin-model';
import { missingProfileLabels } from '../../supabase/functions/_shared/blade-profile-reminder';

test('Relance : détail personnalisé, avec ou sans zone', () => {
  const m = { logo: true, bio: true, city: true, zone: true, services: true, photos: 2 };
  expect(missingProfileLabels(m)).toEqual([
    'Logo ou photo de profil à ajouter', 'Bio à compléter', 'Ville manquante — absent de la carte. Aucune zone renseignée.',
    'Aucune prestation active avec un prix supérieur à 0 €', '2 photos sur 5',
  ]);
  expect(missingProfileLabels({ ...m, zone: false, photos: 1 })).toContain('1 photo sur 5');
  expect(missingProfileLabels({ ...m, zone: false })[2]).toContain('zone renseignée');
  expect(missingProfileLabels({ logo: false, bio: false, city: false, zone: true, services: false, photos: 5 })).toEqual([]);
});

test('Relance : possible à nouveau après 5 minutes (protection contre le double clic)', () => {
  const sent = '2026-12-22T12:00:00Z';
  const end = Date.parse(sent) + 5 * 60_000;
  expect(reminderCooldown(null, end)).toBeNull();
  expect(reminderCooldown(sent, Date.parse(sent) - 1000)).toBe('Relancé à l’instant');
  expect(reminderCooldown(sent, end - 1)).toBe('Relancé à l’instant');
  expect(reminderCooldown(sent, end)).toBeNull();
});
import { paymentLinksError, validateTipLink, safeTipLink, TIP_LINK_ERROR, validatePaymentLink, proAccess, isInactive, needsDeposit, PAYMENT_OPTION_OFF } from './provider-admin-model';

const active = { status: 'active', opt_payment_links: true };

test('a provider not authorized by LCS Barber cannot save a payment link', () => {
  expect(paymentLinksError({ status: 'active', opt_payment_links: false }, 'https://revolut.me/lucas', '')).toBe(PAYMENT_OPTION_OFF);
  expect(paymentLinksError({ status: 'active', opt_payment_links: false }, '', 'https://buy.stripe.com/abc123')).toBe(PAYMENT_OPTION_OFF);
});

test('an unauthorized provider can still clear their links', () => {
  expect(paymentLinksError({ status: 'active', opt_payment_links: false }, '', '')).toBeNull();
});

test('a suspended or pending provider cannot change anything', () => {
  expect(paymentLinksError({ status: 'suspended', opt_payment_links: true }, 'https://revolut.me/lucas', '')).toBe('Compte prestataire non actif');
  expect(paymentLinksError({ status: 'pending', opt_payment_links: true }, '', '')).toBe('Compte prestataire non actif');
});

test('only real revolut.me and buy.stripe.com https links are accepted', () => {
  expect(paymentLinksError(active, 'https://revolut.me/lucas', 'https://buy.stripe.com/test_00g5kk')).toBeNull();
  expect(validatePaymentLink('revolut', 'http://revolut.me/lucas')).not.toBeNull();
  expect(validatePaymentLink('revolut', 'https://revolut.me.evil.com/lucas')).not.toBeNull();
  expect(validatePaymentLink('stripe', 'https://checkout.stripe.com/abc')).not.toBeNull();
  expect(validatePaymentLink('stripe', 'https://buy.stripe.com/abc?x=<script>')).not.toBeNull();
});

test('pro space opens only for active providers or the superadmin', () => {
  expect(proAccess({ status: 'active' }, false)).toBe('open');
  expect(proAccess({ status: 'pending' }, false)).toBe('pending');
  expect(proAccess({ status: 'suspended' }, false)).toBe('suspended');
  expect(proAccess(null, false)).toBe('none');
  expect(proAccess(null, true)).toBe('open');
});

test('a provider is inactive after more than one month (30 days) without activity', () => {
  const now = new Date('2026-11-12T12:00:00Z');
  expect(isInactive('2026-10-12T11:00:00Z', now)).toBe(true);
  expect(isInactive('2026-10-14T12:00:00Z', now)).toBe(false);
});

test('a booking paid by link stays pending until the provider confirms the deposit', () => {
  expect(needsDeposit({ status: 'pending', deposit_paid: false, provider_id: 'p' })).toBe(true);
  expect(needsDeposit({ status: 'confirmed', deposit_paid: true, provider_id: 'p' })).toBe(false);
  expect(needsDeposit({ status: 'pending', deposit_paid: false, provider_id: null })).toBe(false);
});

test('lien de pourboire : Revolut ou Stripe uniquement', () => {
  expect(validateTipLink('')).toBeNull();
  expect(validateTipLink(' https://revolut.me/lucas ')).toBeNull();
  expect(validateTipLink('https://buy.stripe.com/abc_123')).toBeNull();
  expect(validateTipLink('https://evil.example/x')).toBe(TIP_LINK_ERROR);
  expect(validateTipLink('javascript:alert(1)')).toBe(TIP_LINK_ERROR);
  expect(validateTipLink('https://revolut.me.evil.com/lucas')).toBe(TIP_LINK_ERROR);
  expect(safeTipLink('javascript:alert(1)')).toBeNull();
  expect(safeTipLink(null)).toBeNull();
  expect(safeTipLink(' https://revolut.me/lucas')).toBe('https://revolut.me/lucas');
});

test('l’e-mail de relance détaille chaque point à compléter avec son lien', async () => {
  const { missingProfileSteps } = await import('../../supabase/functions/_shared/blade-profile-reminder');
  const steps = missingProfileSteps({ logo: false, bio: true, city: true, zone: true, services: false, photos: 2 });
  expect(steps.map(s => s.title)).toEqual(['Écris ta bio', 'Indique ta ville', 'Ajoute encore 3 photos ou vidéos de ton travail']);
  expect(steps.every(s => s.path.startsWith('/pro/'))).toBe(true);
});
