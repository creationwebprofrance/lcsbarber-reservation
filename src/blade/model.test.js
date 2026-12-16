import { describe, expect, test } from 'bun:test';
import { allowedModes, stepsFor } from '../../supabase/functions/_shared/blade-booking-rules.ts';
import { fixedMode, proNav, proNavFor, receives, searchMode, travels } from './model';
import { bladeRoutes, entryPath, isBladePath, monthCells, openRequests, pendingCount, validateLocalValue } from './model';

describe('Lieux proposés par le professionnel', () => {
  for (const [setting, salon, mobile] of [
    ['domicile', true, false], ['deplacement', false, true], ['both', true, true], [undefined, true, true],
  ]) {
    test(`${setting ?? 'page non chargée'} : profil, recherche et parcours de réservation`, () => {
      const modes = allowedModes(setting);
      expect(receives(modes)).toBe(salon);
      expect(travels(modes)).toBe(mobile);
      expect(modes.includes(searchMode('Chez vous'))).toBe(mobile);
      expect(modes.includes(searchMode('Près de vous'))).toBe(salon);
      expect(fixedMode(modes)).toBe(salon && mobile ? null : setting);
      for (const order of ['service', 'place', 'date']) {
        expect(stepsFor(order, setting).includes('place')).toBe(salon && mobile);
      }
    });
  }
  test('le salon garde la simulation de prix et le superadmin conserve son menu complet', () => {
    const salon = proNavFor(proNav, allowedModes('domicile'), false).map(i => i.path);
    expect(salon).not.toContain('/blade/pro/vehicule');
    expect(salon).toContain('/blade/pro/simulation');
    expect(salon).toContain('/blade/pro/prix');
    expect(proNavFor(proNav, allowedModes('domicile'), true)).toEqual(proNav);
    for (const mode of ['both', 'deplacement', undefined]) {
      expect(proNavFor(proNav, allowedModes(mode), false).map(i => i.path)).toContain('/blade/pro/vehicule');
    }
  });
});

describe('BLADE isolation and empty interface rules', () => {
  test('only the /blade boundary selects the isolated application', () => {
    expect(isBladePath('/blade')).toBe(true);
    expect(isBladePath('/blade/pro/paiements')).toBe(true);
    expect(isBladePath('/blade-other')).toBe(false);
    expect(isBladePath('/reservation')).toBe(false);
    expect(isBladePath('/')).toBe(false);
  });
  test('professional navigation has the six requested destinations plus the barber chat, payments and subscription', () => {
    expect(bladeRoutes.filter(path => path.startsWith('/blade/pro'))).toHaveLength(17); expect(bladeRoutes).toContain('/blade/pro/agenda'); expect(bladeRoutes).not.toContain('/blade/pro/horaires'); expect(bladeRoutes).toContain('/blade/pro/abonnement'); expect(bladeRoutes).toContain('/blade/pro/salon'); expect(bladeRoutes).toContain('/blade/pro/fidelite'); expect(bladeRoutes).toContain('/blade/pro/personnalisation'); expect(bladeRoutes).toContain('/blade/client/fidelite'); expect(bladeRoutes).toContain('/blade/pro/paiements'); expect(bladeRoutes).toContain('/blade/pro/chat');expect(bladeRoutes).toContain('/blade/pro/messages');expect(bladeRoutes).toContain('/blade/pro/relances');
    expect(bladeRoutes).toContain('/blade/pro/prix');
    expect(bladeRoutes).toContain('/blade/pro/emails');
    expect(bladeRoutes).not.toContain('/blade/pro/catalogue');
    expect(bladeRoutes).toContain('/blade/pro/simulation');
  });
  test('empty form values remain empty without invented defaults', () => {
    expect(validateLocalValue('', 'email')).toBe('');
    expect(validateLocalValue('', 'number')).toBe('');
  });
  test('local invalid email and negative numeric values are rejected', () => {
    expect(validateLocalValue('invalid', 'email')).not.toBe('');
    expect(validateLocalValue('-1', 'number')).not.toBe('');
    expect(validateLocalValue('12', 'number')).toBe('');
  });
  test('calendar uses actual requested month without invented availability', () => {
    const dates = monthCells(new Date(2026, 9, 7));
    expect(dates.slice(0, 4)).toEqual([null, null, null, 1]);
    expect(dates.filter(value => value !== null)).toHaveLength(31);
    expect(dates.at(-1)).toBe(null);
  });
});
test('the site root opens BLADE, other LCS Barber addresses stay unchanged', () => {
  expect(entryPath('/')).toBe('/blade');
  expect(entryPath('/reservation')).toBe('/reservation');
  expect(entryPath('/lcsbarber')).toBe('/lcsbarber');
  expect(entryPath('/blade/client')).toBe('/blade/client');
});

describe('Demandes de créneau ouvertes', () => {
  const request = { client_email: ' Alex@exemple.fr ', requested_date: '2026-12-16', requested_time: '10:30:00' };
  const booking = { client_email: 'alex@EXEMPLE.fr ', appointment_date: request.requested_date, appointment_time: '10:30', status: 'confirmed' };

  test('le badge inclut les demandes anciennes, ouvertes et complétées uniquement', () => {
    const open = { ...request, status: 'open' };
    const completed = { ...request, status: 'completed', client_reply: 'Précisions' };
    const hidden = ['refused', 'info_requested'].map(status => ({ ...request, status }));
    const visible = openRequests([request, open, ...hidden, completed], []);
    expect(visible).toEqual([request, open, completed]);
    expect(pendingCount(visible.length, [], request.requested_date)).toBe(3);
    expect(openRequests([completed], [booking])).toEqual([]);
    expect(openRequests([...hidden, completed], [{ ...booking, status: 'cancelled' }])).toEqual([completed]);
  });
  test('compare les emails normalisés et les heures à la minute', () => {
    expect(openRequests([request], [booking])).toEqual([]);
    expect(openRequests([request], [{ ...booking, appointment_time: '10:30:45', status: 'completed' }])).toEqual([]);
  });
  test('conserve les autres emails, dates et heures', () => {
    const others = [{ ...request, client_email: 'lea@exemple.fr' }, { ...request, requested_date: '2026-12-17' }, { ...request, requested_time: '10:31' }];
    expect(openRequests([request, ...others], [booking])).toEqual(others);
  });
  test('rouvre après annulation et ne compte qu’une fois un rendez-vous en attente', () => {
    const cancelled = { ...booking, status: 'cancelled' };
    expect(openRequests([request], [cancelled])).toEqual([request]);
    const bookings = [cancelled, { ...booking, status: 'pending' }];
    expect(pendingCount(openRequests([request], bookings).length, bookings, request.requested_date)).toBe(1);
  });
});

test('Agenda additionne les créneaux et les réservations pending dès aujourd’hui, sans limite de 30 jours', () => {
  const today = '2026-12-14';
  expect(pendingCount(0, [], today)).toBe(0);
  expect(pendingCount(2, [
    { status: 'pending', appointment_date: '2026-12-13' },
    { status: 'confirmed', appointment_date: today },
    { status: 'cancelled', appointment_date: '2026-12-15' },
    { status: 'pending', appointment_date: today },
    { status: 'pending', appointment_date: '2027-02-01' },
  ], today)).toBe(4);
  expect(pendingCount(12, [], today)).toBe(12);
});
