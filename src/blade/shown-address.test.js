import { expect, test } from 'bun:test';
import { DOMICILE_ADDRESS } from '../../supabase/functions/_shared/blade-booking-rules.ts';
import { shownAddress } from './customization-model.ts';

test('Une adresse masquée reste absente même pour LCS', () => {
  for (const lcs of [true, false]) {
    expect(shownAddress({ salon_address_visible: false }, lcs)).toBeNull();
    expect(shownAddress({ salon_address_visible: false, salon_address: 'Adresse privée' }, lcs)).toBeNull();
  }
});

test('Un pro mobile uniquement ne montre ni son ancienne adresse ni celle par défaut de LCS', () => {
  expect(shownAddress({ booking_modes: 'deplacement', salon_address: 'Ancien salon' }, false)).toBeNull();
  expect(shownAddress({ booking_modes: 'deplacement' }, true)).toBeNull();
  expect(shownAddress({ booking_modes: 'domicile', salon_address: 'Salon' }, false)).toBe('Salon');
  expect(shownAddress({ booking_modes: 'both' }, true)).toBe(DOMICILE_ADDRESS);
});

test('L’adresse saisie prime et seul LCS a une adresse par défaut', () => {
  expect(shownAddress({ salon_address: ' Nouvelle adresse ', salon_address_visible: true }, true)).toBe('Nouvelle adresse');
  expect(shownAddress({ salon_address: 'Salon' }, false)).toBe('Salon');
  expect(shownAddress({ salon_address: '  ' }, true)).toBe(DOMICILE_ADDRESS);
  expect(shownAddress({ salon_address: null }, false)).toBeNull();
});
