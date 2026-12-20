import { expect, test } from 'bun:test';
import { bookingPlace, servicePrice } from './booking-place';

test('le lieu doit être proposé par le pro', () => {
  const both = ['domicile', 'deplacement'];
  expect(bookingPlace('domicile', both)).toBe('domicile');
  expect(bookingPlace('deplacement', both)).toBe('deplacement');
  expect(bookingPlace('domicile', ['deplacement'])).toBeNull();
  expect(bookingPlace('salon', both)).toBeNull();
  expect(bookingPlace(null, both)).toBeNull();
});

test('la grille sur place est propre à LCS Barber', () => {
  const service = { name: 'Autre', price: 42 };
  expect(servicePrice(service, true, 'domicile')).toBeNull();
  expect(servicePrice(service, false, 'domicile')).toBe(42);
  expect(servicePrice(service, true, 'deplacement')).toBe(42);
  expect(servicePrice({ ...service, name: 'Contours' }, true, 'domicile')).toBe(10);
});
