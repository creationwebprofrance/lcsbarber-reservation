import { expect, test } from 'bun:test';
import { canBook, filterProviders, markerLocation, profileBadge } from './discovery-model';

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
