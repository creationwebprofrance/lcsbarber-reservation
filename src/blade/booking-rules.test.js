import { describe, expect, test } from 'bun:test';
import { bookingMonths, bookingTotals, cartConflict, requestDays } from '../../supabase/functions/_shared/blade-booking-rules.ts';

test('conflits dans les deux sens, bornes exclues et passage de minuit', () => {
  const a = { date: '2026-12-31', time: '23:30', duration: 60 };
  const b = { date: '2027-01-01', time: '00:00', duration: 30 };
  expect(cartConflict([], a)).toBe(false);
  expect(cartConflict([a], a)).toBe(true);
  expect(cartConflict([a], { ...a, time: '23:00', duration: 31 })).toBe(true);
  expect(cartConflict([a], { ...a, time: '23:00', duration: 30 })).toBe(false);
  expect(cartConflict([a], b)).toBe(true);
  expect(cartConflict([b], a)).toBe(true);
  expect(cartConflict([a], { ...b, time: '00:30' })).toBe(false);
  expect(cartConflict([a], { ...a, date: b.date })).toBe(false);
});

test('quota par mois du rendez-vous, même si les dates sont mélangées', () => {
  const months = bookingMonths(['2026-12-31', '2027-01-01', '2026-12-30'].map(date => ({ date })));
  expect([...months]).toEqual([['2026-12', [0, 2]], ['2027-01', [1]]]);
});

test('les acomptes sont calculés séparément puis additionnés', () => {
  expect(bookingTotals([12.1, 13.2].map(total => ({ quote: { total }, deposit: depositFor(total) }))))
    .toEqual({ total: 25.3, deposit: 20 });
});

describe('Indisponibilités en heure de Paris', () => {
  const date = '2026-07-14';
  const now = new Date('2026-07-13T21:59:00Z');
  const ranges = [{ start: '09:00', end: '11:10', mode: 'domicile' }, { start: '13:00', end: '14:00', mode: 'deplacement' }];
  const busy = [{ starts_at: '2026-07-14T07:45:00Z', ends_at: '2026-07-14T08:30:00Z' }];
  const calendar = { days: [{ date, ranges }], busy };
  test('filtre par lieu, conserve les heures grisées et exclut une fin de plage trop courte', () => {
    const [day] = requestDays(calendar, 'domicile', now);
    expect(day.slots.map(s => [s.time, s.disabled])).toEqual([['09:00', false], ['09:30', true], ['10:00', true], ['10:30', false]]);
    expect(day.disabled).toBe(false);
  });
  test('une prestation plus longue peut chevaucher le début sans y démarrer', () => {
    expect(bookableSlots(['09:00', '10:30'], [], date, date, 0, busy, 60)).toEqual(['10:30']);
    expect(bookableSlots(['09:00'], [], date, date, 0, busy, 45)).toEqual(['09:00']);
  });
  test('jour passé, heure passée et jour fermé', () => {
    expect(requestDays(calendar, 'domicile', new Date('2026-07-14T22:01:00Z'))[0].disabled).toBe(true);
    expect(requestDays(calendar, 'domicile', new Date('2026-07-14T07:00:00Z'))[0].slots[0].disabled).toBe(true);
    expect(requestDays({ days: [{ date, ranges: [] }], busy: [] }, 'domicile', now)[0].disabled).toBe(true);
  });
  test('journée entière de 25 heures, jusqu’à minuit inclus côté ouverture', () => {
    const days = [{ date: '2026-10-25', ranges: [{ start: '23:00', end: '00:00', mode: 'both' }] }];
    const busy = [{ starts_at: '2026-10-24T22:00:00Z', ends_at: '2026-10-25T23:00:00Z' }];
    const [day] = requestDays({ days, busy }, 'deplacement', now);
    expect(day.slots.length).toBe(2);
    expect(day.disabled).toBe(true);
  });
  test('heure inexistante au passage à l’heure d’été', () => {
    expect(bookableSlots(['02:00', '02:30', '03:00'], [], '2026-03-29', '2026-03-28', 0)).toEqual(['03:00']);
  });
});
import { slotsForDate, bookableSlots, quote, depositFor, initialStatus, travelFee, parisInstant, addDaysIso, DEFAULT_PRICING as P } from '../../supabase/functions/_shared/blade-booking-rules.ts';

const rules = [
  { day_of_week: 4, start_time: '22:00:00', end_time: '00:00:00', is_available: true, mode: 'domicile' },
  { day_of_week: 4, start_time: '10:00:00', end_time: '11:00:00', is_available: true, mode: 'deplacement' },
];
describe('BLADE booking rules', () => {
  test('evening range up to midnight includes 23:30 and respects the mode', () => {
    expect(slotsForDate(rules, [], 'domicile', '2026-11-12')).toEqual(['22:00', '22:30', '23:00', '23:30']);
    expect(slotsForDate(rules, [], 'deplacement', '2026-11-12')).toEqual(['10:00', '10:30']);
  });
  test('a closed day override blocks the mode, a timed override replaces weekly hours', () => {
    expect(slotsForDate(rules, [{ date: '2026-11-12', start_time: null, end_time: null, is_available: false, mode: 'both' }], 'domicile', '2026-11-12')).toEqual([]);
    expect(slotsForDate(rules, [{ date: '2026-11-12', start_time: '14:00', end_time: '15:00', is_available: true, mode: 'domicile' }], 'domicile', '2026-11-12')).toEqual(['14:00', '14:30']);
  });
  test('taken and past slots are not bookable', () => {
    expect(bookableSlots(['10:00', '10:30', '11:00'], ['10:30:00'], '2026-11-12', '2026-11-12', 10 * 60 + 15)).toEqual(['11:00']);
  });
  test('"le client se déplace" uses 10/15/20 € without travel fee and refuses other services', () => {
    expect(quote({ name: 'Coupe classique', price: 20 }, 'domicile', '2026-11-15', '14:00', '2026-11-12', P, 60).total).toBe(15);
    expect(quote({ name: 'Coupe enfant', price: 15 }, 'domicile', '2026-11-13', '14:00', '2026-11-12', P)).toBeNull();
  });
  test('travel mode adds Sunday 10 €, late hour and travel fees', () => {
    const q = quote({ name: 'Coupe + barbe', price: 25 }, 'deplacement', '2026-11-15', '20:00', '2026-11-12', P, 45);
    expect([q.sunday, q.hourly, q.travel, q.total]).toEqual([10, 5, 20, 60]);
  });
  test('travel under 20 minutes is free', () => { expect(travelFee(19, P)).toBe(0); });
  test('deposit is half the total with 10 € minimum under 20 €', () => { expect(depositFor(15)).toBe(10); expect(depositFor(25)).toBe(12.5); });
  test('booking stays pending only when the provider can collect a deposit by link', () => {
    expect(initialStatus({ opt_payment_links: true, revolut_url: 'https://revolut.me/x', stripe_link_url: null })).toBe('pending');
    expect(initialStatus({ opt_payment_links: true, revolut_url: null, stripe_link_url: null })).toBe('confirmed');
    expect(initialStatus({ opt_payment_links: false, revolut_url: 'https://revolut.me/x', stripe_link_url: null })).toBe('confirmed');
  });
});

describe('parisInstant', () => {
  test('hiver : Paris = UTC+1', () => { expect(parisInstant('2026-12-01', '19:30').toISOString()).toBe('2026-12-01T18:30:00.000Z'); });
  test('été : Paris = UTC+2', () => { expect(parisInstant('2026-07-14', '10:00:00').toISOString()).toBe('2026-07-14T08:00:00.000Z'); });
  test('jour du passage à l’heure d’été', () => { expect(parisInstant('2026-03-29', '12:00').toISOString()).toBe('2026-03-29T10:00:00.000Z'); });
  test('jour du passage à l’heure d’hiver', () => { expect(parisInstant('2026-10-25', '12:00').toISOString()).toBe('2026-10-25T11:00:00.000Z'); });
  test('veilles et nuits de changement d’heure', () => {
    expect(parisInstant('2026-03-28', '19:00').toISOString()).toBe('2026-03-28T18:00:00.000Z');
    expect(parisInstant('2026-10-24', '19:00').toISOString()).toBe('2026-10-24T17:00:00.000Z');
    expect(parisInstant('2026-10-25', '01:59').toISOString()).toBe('2026-10-24T23:59:00.000Z');
    expect(parisInstant('2026-12-31', '00:00').toISOString()).toBe('2026-12-30T23:00:00.000Z');
  });
  test('addDaysIso traverse les mois', () => { expect(addDaysIso('2026-12-01', -1)).toBe('2026-11-30'); expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01'); });
});
