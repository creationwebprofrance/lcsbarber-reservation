import { describe, expect, test } from 'bun:test';
import { addRange, dayPlan, gridTimes, mondayOf, normalizeHours, rangeAt, removeRange, shift, suggestedEnd, visibleDates, weekOf } from './agenda-model';

const hours = normalizeHours({
  legacy: false,
  rules: [{ day_of_week: 2, start_time: '09:00:00', end_time: '12:00:00', mode: 'both' }, { day_of_week: 2, start_time: '14:00', end_time: '19:00', mode: 'domicile' }],
  overrides: [
    { id: 'a', date: '2026-12-08', is_available: true, start_time: '10:00:00', end_time: '13:00:00', mode: 'x' },
    { id: 'b', date: '2026-12-15', is_available: false, start_time: null, end_time: null, mode: 'both' },
  ],
});

describe('agenda pro', () => {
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
    const times = gridTimes([dayPlan(hours, '2026-12-01')], ['07:30']);
    expect(times[0]).toBe('07:30');
    expect(times[times.length - 1]).toBe('19:30');
    expect(gridTimes([{ source: 'day', ranges: [{ start_time: '22:00', end_time: '00:00', mode: 'both' }] }], []).at(-1)).toBe('23:30');
    expect(suggestedEnd([{ start_time: '14:00', end_time: '19:00', mode: 'both' }], '13:00')).toBe('14:00');
    expect(suggestedEnd([], '23:00')).toBe('00:00');
  });
});
