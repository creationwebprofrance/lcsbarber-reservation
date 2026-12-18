import { expect, test } from 'bun:test';
import { canBook, framingPoints, mapProviders, filterProviders, groupMarkers, markerLocation, profileBadge, unplacedProviders } from './discovery-model';

test('les deux logos de Louvres se regroupent puis se séparent au zoom', () => {
  const lcs = { x: 100, y: 120 }, jj = { x: 103, y: 118 };
  const other = { x: 300, y: 20 };
  const groups = groupMarkers([lcs, jj, other]);
  expect(groups).toHaveLength(2);
  expect(groups.find(g => g.includes(lcs))).toContain(jj);
  expect(groupMarkers([lcs, { ...jj, x: 180 }, other])).toHaveLength(3);
  expect(groupMarkers([])).toEqual([]);
});

test('points identiques et voisin commun ne perdent ni ne dupliquent de marqueur', () => {
  const points = [0, 100, 100, 50].map(x => ({ x, y: 0 }));
  const groups = groupMarkers(points);
  expect(groups).toHaveLength(1);
  expect(groups.flat()).toHaveLength(4);
  expect(new Set(groups.flat())).toEqual(new Set(points));
});

test('les dix profils restent accessibles même si Saint-Joseph échoue', () => {
  const rows = ['Louvres 95380', 'Louvres', 'Villeneuve Saint Georges', 'Argenteuil', 'Saint-Joseph',
    null, '', '  ', null, null].map((city, provider_id) => ({ city, provider_id }));
  const placed = new Set([0, 1, 2, 3]);
  expect(unplacedProviders(rows, placed)).toEqual({ missing: rows.slice(5), unknown: [rows[4]] });
  placed.add(4);
  expect(unplacedProviders(rows, placed)).toEqual({ missing: rows.slice(5), unknown: [] });
});

test('métier et mode se cumulent, même pour les profils incomplets', () => {
  const mobile = { trades: ['barber', 'locks'], home: true, near: false, complete: false };
  const salon = { trades: ['barber'], home: false, near: true, complete: true };
  const other = { trades: [], home: true, near: true };
  const all = [mobile, salon, other];
  expect(filterProviders(all, 'barber', 'deplacement').results).toEqual([mobile]);
  expect(filterProviders(all, 'barber', 'domicile').results).toEqual([salon]);
  expect(filterProviders(all, null, 'domicile').results).toEqual([salon, other]);
  expect(filterProviders(all, 'locks', 'domicile')).toEqual({ hasTrade: true, results: [] });
  expect(filterProviders(all, 'coiffure', 'domicile').hasTrade).toBe(false);
});

test('la ville est obligatoire et une paire valide prime sur le géocodage', () => {
  const row = { city: '  Le Havre ', latitude: 49, longitude: 0 };
  expect(markerLocation(row)).toEqual({ point: { lat: 49, lng: 0 }, town: 'Le Havre' });
  expect(markerLocation({ ...row, city: ' ' })).toBeNull();
  expect(markerLocation({ ...row, city: null })).toBeNull();
  for (const bad of [{ latitude: null }, { latitude: -91 }, { longitude: 181 }, { longitude: NaN }])
    expect(markerLocation({ ...row, ...bad })).toEqual({ point: null, town: 'Le Havre' });
  expect(markerLocation({ city: '12 rue Test', latitude: null, longitude: null })).toBeNull();
});

test('badge explicite et compatibilité avec les anciennes fiches', () => {
  expect(profileBadge(false)).toBe('Profil incomplet');
  expect(profileBadge(true)).toBeNull();
  expect(profileBadge(undefined)).toBeNull();
  expect(canBook({ services: [] })).toBe(true);
});

test('un profil incomplet requiert une prestation tarifée et respecte le refus serveur', () => {
  const page = { complete: false, bookable: true, services: [{ price: 20 }] };
  expect(canBook(page)).toBe(true);
  expect(canBook({ ...page, bookable: false })).toBe(false);
  expect(canBook({ ...page, services: [] })).toBe(false);
  expect(canBook({ ...page, services: [{ price: 0 }, { price: null }] })).toBe(false);
});

test('la carte montre les pros du métier quel que soit le lieu de prestation', () => {
  const rows = [{ provider_id: 'a', home: true, near: false, trades: [] }, { provider_id: 'b', home: false, near: true, trades: [] }];
  expect(mapProviders(rows, null).map(p => p.provider_id)).toEqual(['a', 'b']);
});

test('le cadrage privilégie les pros en Île-de-France', () => {
  const louvres = { lat: 49.04, lng: 2.5 }, manche = { lat: 49.6, lng: -1.5 };
  expect(framingPoints([louvres, manche])).toEqual([louvres]);
  expect(framingPoints([manche])).toEqual([manche]);
});
