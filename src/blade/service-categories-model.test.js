import { describe, expect, test } from 'bun:test';
import { cleanCategoryName, groupServices, moveItem, servicesCount, OTHER_GROUP } from './service-categories-model';

const s = (id, category_id = null) => ({ id, category_id });

describe('catégories de prestations', () => {
  test('sans catégorie utilisée, un seul groupe sans nom (affichage inchangé)', () => {
    expect(groupServices([s('a'), s('b')], [])).toEqual([{ id: null, name: null, services: [s('a'), s('b')] }]);
    expect(groupServices([s('a')], [{ id: 'c1', name: 'Locks' }])).toEqual([{ id: null, name: null, services: [s('a')] }]);
    expect(groupServices([], [{ id: 'c1', name: 'Locks' }])).toEqual([]);
  });
  test('groupes dans l’ordre des catégories, puis « Autres prestations »', () => {
    const cats = [{ id: 'c2', name: 'Tissage' }, { id: 'c1', name: 'Locks' }, { id: 'c3', name: 'Vide' }];
    const g = groupServices([s('a', 'c1'), s('b'), s('c', 'c2'), s('d', 'c1'), s('e', 'inconnue')], cats);
    expect(g.map(x => x.name)).toEqual(['Tissage', 'Locks', OTHER_GROUP]);
    expect(g[1].services.map(x => x.id)).toEqual(['a', 'd']);
    expect(g[2].services.map(x => x.id)).toEqual(['b', 'e']);
  });
  test('nom nettoyé et borné', () => {
    expect(cleanCategoryName('  Pose   perruque ')).toBe('Pose perruque');
    expect(cleanCategoryName('   ')).toBeNull();
    expect(cleanCategoryName('x'.repeat(61))).toBeNull();
  });
  test('déplacement et libellé', () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(servicesCount(1)).toBe('1 prestation');
    expect(servicesCount(4)).toBe('4 prestations');
  });
});
