import { describe, expect, test } from 'bun:test';
import { bookingAtHome } from '../../supabase/functions/_shared/blade-booking-rules.ts';
import { addRange, blockLabel, blocksAt, dayBlock, dayPlan, DAY_TIMES, editableBlock, mondayOf, normalizeHours, rangeAt, removeRange, replaceRange, shift, suggestedEnd, visibleDates, weekOf } from './agenda-model';

const hours = normalizeHours({
  legacy: false,
  rules: [{ day_of_week: 2, start_time: '09:00:00', end_time: '12:00:00', mode: 'both' }, { day_of_week: 2, start_time: '14:00', end_time: '19:00', mode: 'domicile' }],
  overrides: [
    { id: 'a', date: '2026-12-08', is_available: true, start_time: '10:00:00', end_time: '13:00:00', mode: 'x' },
    { id: 'b', date: '2026-12-15', is_available: false, start_time: null, end_time: null, mode: 'both' },
  ],
});

describe('agenda pro', () => {
  test('distingue les adresses du salon et du client', () => {
    expect(bookingAtHome(null, 'Salon')).toBe(false);
    expect(bookingAtHome('Chez le professionnel', null)).toBe(false);
    expect(bookingAtHome(' Salon ', 'Salon')).toBe(false);
    expect(bookingAtHome('Rue du client', 'Salon')).toBe(true);
  });
  test('remplace une plage sans la compter deux fois et conserve les originales en cas d’erreur', () => {
    const ranges = weekOf(hours.rules)[2];
    const [first, second] = ranges;
    const next = { ...first, start_time: '10:00', end_time: '14:00', mode: 'deplacement' };
    expect(replaceRange(ranges, first, next)).toEqual({ ranges: [next, second], error: '' });
    expect(replaceRange(ranges, next, first).error).toContain('n’existe plus');
    const conflict = replaceRange(ranges, first, { ...next, mode: 'both', end_time: '14:30' });
    expect(conflict.error).toContain('chevauche');
    expect(conflict.ranges).toEqual([first, second]);
  });
  test('une indisponibilité peut finir à minuit mais pas déborder sur un autre jour', () => {
    const start = { date: '2026-12-31', time: '00:00' };
    expect(editableBlock(start, { date: '2027-01-01', time: '00:00' })).toBe(true);
    expect(editableBlock(start, { date: '2027-01-01', time: '00:30' })).toBe(false);
    expect(editableBlock(start, { date: '2027-01-02', time: '00:00' })).toBe(false);
  });
  test('jours affichés', () => {
    expect(mondayOf('2026-12-06')).toBe('2026-11-30');
    expect(visibleDates('Semaine', '2026-12-02')).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    const month = visibleDates('Mois', '2026-12-17');
    expect(month[0]).toBe('2026-11-30');
    expect(month.length % 7).toBe(0);
    expect(month).toContain('2026-12-31');
    expect(shift('Mois', '2026-01-31', 1)).toBe('2026-02-01');
    expect(shift('Semaine', '2026-12-28', 1)).toBe('2027-01-04');
  });
  test('plages du jour : semaine type, horaires spéciaux, fermeture', () => {
    expect(dayPlan(hours, '2026-12-01')).toEqual({ source: 'week', ranges: [{ start_time: '09:00', end_time: '12:00', mode: 'both' }, { start_time: '14:00', end_time: '19:00', mode: 'domicile' }] });
    expect(dayPlan(hours, '2026-12-08')).toEqual({ source: 'day', ranges: [{ start_time: '10:00', end_time: '13:00', mode: 'both' }] });
    expect(dayPlan(hours, '2026-12-15')).toEqual({ source: 'closed', ranges: [] });
    expect(dayPlan(hours, '2026-12-02').ranges).toEqual([]);
  });
  test('case dans une plage', () => {
    const { ranges } = dayPlan(hours, '2026-12-01');
    expect(rangeAt(ranges, '11:30')?.start_time).toBe('09:00');
    expect(rangeAt(ranges, '12:00')).toBeNull();
    expect(rangeAt([{ start_time: '22:00', end_time: '00:00', mode: 'both' }], '23:30')?.start_time).toBe('22:00');
  });
  test('ajout et retrait de disponibilités', () => {
    const { ranges } = dayPlan(hours, '2026-12-01');
    expect(addRange(ranges, { start_time: '12:00', end_time: '14:00', mode: 'both' }).ranges.map(r => r.start_time)).toEqual(['09:00', '12:00', '14:00']);
    expect(addRange(ranges, { start_time: '11:00', end_time: '13:00', mode: 'both' }).error).toContain('chevauche');
    expect(addRange(ranges, { start_time: '13:00', end_time: '12:00', mode: 'both' }).error).not.toBe('');
    expect(removeRange(ranges, ranges[0])).toEqual([ranges[1]]);
  });
  test('semaine type et grille', () => {
    expect(weekOf(hours.rules)[2].length).toBe(2);
    expect(DAY_TIMES.length).toBe(48);
    expect([DAY_TIMES[0], DAY_TIMES[1], DAY_TIMES.at(-1)]).toEqual(['00:00', '00:30', '23:30']);
    expect(suggestedEnd([{ start_time: '14:00', end_time: '19:00', mode: 'both' }], '13:00')).toBe('14:00');
    expect(suggestedEnd([], '23:00')).toBe('00:00');
  });

  test('indisponibilités dans la grille', () => {
    const at = (date, time) => ({ date, time });
    const day = '2026-12-24';
    const b = dayBlock('x', null, at(day, '14:15'), at(day, '15:30'), day);
    expect(blockLabel(b)).toBe('14:15 – 15:30');
    expect(['13:30', '14:00', '15:00', '15:30'].map(t => blocksAt([b], t).length)).toEqual([0, 1, 1, 0]);
    expect(dayBlock('x', null, at(day, '14:00'), at(day, '15:00'), '2026-12-25')).toBeNull();
    const whole = dayBlock('y', null, at(day, '00:00'), at('2026-12-25', '00:00'), day);
    expect(blockLabel(whole)).toBe('Journée entière');
    expect(dayBlock('y', null, at(day, '00:00'), at('2026-12-25', '00:00'), '2026-12-25')).toBeNull();
    expect(suggestedEnd([], '23:30', 60)).toBe('00:00');
    expect(suggestedEnd([], '14:00', 60)).toBe('15:00');
  });
});
