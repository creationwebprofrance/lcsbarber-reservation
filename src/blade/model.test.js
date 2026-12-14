import { describe, expect, test } from 'bun:test';
import { bladeRoutes, entryPath, isBladePath, monthCells, pendingCount, validateLocalValue } from './model';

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
