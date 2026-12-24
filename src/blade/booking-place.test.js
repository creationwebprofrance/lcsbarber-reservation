import { expect, test } from 'bun:test';
import { bookingPlace, bookingRequest, servicePrice, servicePriceText } from './booking-place';

test('le panier envoie seulement les choix et conserve la personne après retrait', () => {
  const first = { service: { id: 'a', price: 99, price_label: 'Dès 99 €' }, mode: 'domicile', date: '2027-01-02', time: '10:00',
    person: ' ', address: 'Adresse précédente', duration: 45, estimate: { deposit: 5 } };
  const second = { ...first, mode: 'deplacement', time: '12:00', address: ' 1 rue Exemple ', person: ' Zoé ' };
  const a = { service_id: 'a', mode: 'domicile', date: first.date, time: '10:00' };
  const b = { ...a, mode: 'deplacement', time: '12:00', address: '1 rue Exemple', person: 'Zoé' };
  expect(bookingRequest([first, second])).toEqual({ action: 'create_many', items: [a, b] });
  expect(bookingRequest([second])).toEqual({ action: 'create', ...b });
  expect(bookingRequest(Array(5).fill(first)).items).toHaveLength(5);
  expect(() => bookingRequest(Array(6).fill(first))).toThrow();
  expect(() => bookingRequest([])).toThrow();
});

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
  const contours = { name: 'Contours', price: 10, price_label: 'Dès 10 €' };
  expect(servicePriceText(contours, true, 'domicile')).toBe('10 €');
  expect(servicePriceText(contours, true, 'deplacement')).toBe('Dès 10 €');
  expect(servicePriceText(contours, false, 'domicile')).toBe('Dès 10 €');
});
