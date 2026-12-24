import { expect, test } from 'bun:test';
import { bookableSlots, serviceDuration } from '../../supabase/functions/_shared/blade-booking-rules.ts';
import { durationLabel } from './booking-place';
import { serviceSchema } from './provider-model.ts';

const service = { name: 'Coupe', price: 20, is_active: true, description: null, duration_minutes: 45, duration_domicile_minutes: 30 };

test('seul le mode domicile applique la durée sur place', () => {
  expect(serviceDuration(service, 'domicile')).toBe(30);
  expect(serviceDuration(service, 'deplacement')).toBe(45);
  expect(durationLabel(service, null)).toBe('45\u00a0min · sur place 30\u00a0min');
  expect(durationLabel(service, 'domicile')).toBe('30\u00a0min');
});

test('la durée habituelle reste valable sans durée sur place positive', () => {
  for (const value of [undefined, null, 0, -1]) {
    expect(serviceDuration({ ...service, duration_domicile_minutes: value }, 'domicile')).toBe(45);
  }
  expect(serviceDuration({ duration_minutes: 0 }, 'deplacement')).toBe(30);
});

test('un champ vidé efface la durée, un champ absent la préserve', () => {
  const parse = value => serviceSchema.safeParse({ ...service, duration_domicile_minutes: value });
  expect(parse('').data.duration_domicile_minutes).toBeNull();
  expect(parse(undefined).data.duration_domicile_minutes).toBeUndefined();
  expect(serviceDuration(parse('').data, 'domicile')).toBe(45);
  for (const value of ['5', '600', null]) expect(parse(value).success).toBe(true);
  for (const value of ['4', '601', '5.5', 'abc']) expect(parse(value).success).toBe(false);
});

test('un créneau de 30\u00a0minutes avant une absence suffit uniquement sur place', () => {
  const blocks = [{ starts_at: '2026-07-14T07:30:00Z', ends_at: '2026-07-14T09:00:00Z' }];
  const slots = mode => bookableSlots(['09:00'], [], '2026-07-14', '2026-07-13', 0, blocks, serviceDuration(service, mode));
  expect(slots('domicile')).toEqual(['09:00']);
  expect(slots('deplacement')).toEqual([]);
});
