import { expect, test } from 'bun:test';
import { cleanLevels, levelOf } from './level-model';
import { durationPatch, groupsForEditor } from './service-categories-model';

test('niveau : seules les trois valeurs connues passent', () => {
  expect(levelOf('confirme')).toBe('confirme');
  expect(levelOf('expert')).toBeNull();
  expect(cleanLevels({ a: 'debutant', b: 'x', c: null })).toEqual({ a: 'debutant' });
  expect(cleanLevels(null)).toEqual({});
  expect(cleanLevels(['debutant'])).toEqual({});
});
test('durée modifiée depuis la liste', () => {
  const s = { duration_minutes: 45, duration_domicile_minutes: null };
  expect(durationPatch(s, null, '60', '')).toEqual({ duration_minutes: 60, duration_domicile_minutes: null });
  expect(durationPatch(s, null, '60', '40')).toEqual({ duration_minutes: 60, duration_domicile_minutes: 40 });
  expect(durationPatch(s, 'deplacement', '30', '')).toEqual({ duration_minutes: 30 });
  expect(durationPatch(s, 'domicile', '30', '')).toEqual({ duration_minutes: 30 });
  // Durée sur place spécifique, au seul mode sur place : c'est elle qui compte.
  expect(durationPatch({ duration_minutes: 45, duration_domicile_minutes: 40 }, 'domicile', '35', '')).toEqual({ duration_minutes: 45, duration_domicile_minutes: 35 });
  expect(durationPatch(s, null, '33', '')?.duration_minutes).toBe(33);
  for (const bad of ['', '0', '1441', '30.5', 'abc']) expect(durationPatch(s, null, bad, '')).toBeNull();
  expect(durationPatch(s, null, '45', '3')).toBeNull();
});
test('éditeur : les catégories vides restent visibles', () => {
  const cats = [{ id: 'a', name: 'Coupes' }, { id: 'b', name: 'Barbe' }];
  const g = groupsForEditor([{ id: 1, category_id: 'a' }, { id: 2, category_id: null }], cats);
  expect(g.map(x => [x.name, x.services.length])).toEqual([['Coupes', 1], ['Barbe', 0], ['Autres prestations', 1]]);
  expect(groupsForEditor([{ id: 1 }], []).map(x => x.name)).toEqual([null]);
});
