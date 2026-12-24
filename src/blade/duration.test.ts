// @ts-ignore Les types de Bun ne font pas partie de l’application web.
import { expect, test } from 'bun:test';
import { endTime, fmtDuration, splitDuration, totalMinutes } from './duration';

test('durées en heures et minutes insécables', () => {
  expect([45, 60, 90, 65, 1440].map(fmtDuration)).toEqual([
    '45\u00a0min', '1\u00a0h', '1\u00a0h\u00a030', '1\u00a0h\u00a005', '24\u00a0h',
  ]);
});

test('la saisie conserve les minutes et distingue vide et zéro', () => {
  for (let i = 0; i <= 1440; i++) expect(totalMinutes(splitDuration(i))).toBe(String(i));
  expect(totalMinutes(splitDuration(null))).toBe('');
  expect(totalMinutes({ heures: '2', minutes: '' })).toBe('120');
  expect(totalMinutes({ heures: '', minutes: '05' })).toBe('5');
  expect(totalMinutes({ heures: '', minutes: '0' })).toBe('0');
});

test('aucune conversion silencieuse des saisies invalides', () => {
  for (const bad of ['-1', '1.5', '2,5', '1e1', ' ', 'a']) {
    expect(totalMinutes({ heures: bad, minutes: '' })).toBeNull();
    expect(totalMinutes({ heures: '1', minutes: bad })).toBeNull();
  }
  expect(totalMinutes({ heures: '1', minutes: '60' })).toBeNull();
});

test('heure de fin, y compris le lendemain', () => {
  expect(endTime('14:00', 90)).toBe('15:30');
  expect(endTime('23:30', 30)).toBe('00:00');
  expect(endTime('23:55', 70)).toBe('01:05');
  expect(endTime('08:15', 1440)).toBe('08:15');
});
