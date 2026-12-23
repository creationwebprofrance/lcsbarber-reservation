import { expect, test } from 'bun:test';
import { cityValue, matchCommune, parseCity, parseCommunes } from './location-model';
import { markerLocation } from './discovery-model';

const raw = [{ nom: 'Saint-Joseph', centre: { coordinates: [-61.0407, 14.6835] }, departement: { code: '972', nom: 'Martinique' } }];
const louvres = parseCommunes(['Villeron', 'Louvres', 'Épiais-lès-Louvres'].map(nom => ({ nom, centre: { coordinates: [2.5, 49.04] }, departement: { code: '95', nom: "Val-d'Oise" } })));

test('localisation : outre-mer et métropole', () => {
  const [sj] = parseCommunes(raw);
  const text = cityValue(sj, '97212');
  expect(text).toBe('Saint-Joseph (Martinique) 97212');
  expect(parseCity(text)).toEqual({ name: 'Saint-Joseph', cp: '97212' });
  expect(sj.lat).toBeCloseTo(14.68, 1);
  expect(sj.lng).toBeLessThan(-60);
  // La carte doit accepter le texte enregistré.
  expect(markerLocation({ city: text, latitude: null, longitude: null })?.town).toBe(text);
  expect(cityValue(matchCommune(louvres, 'louvres'), '95380')).toBe('Louvres 95380');
});
test('localisation : anciennes saisies et choix de la commune', () => {
  expect(parseCity('95380 Louvres')).toEqual({ name: 'Louvres', cp: '95380' });
  expect(parseCity('Saint-Joseph')).toEqual({ name: 'Saint-Joseph', cp: '' });
  expect(parseCity(null)).toEqual({ name: '', cp: '' });
  expect(matchCommune(louvres, 'EPIAIS LES LOUVRES')?.name).toBe('Épiais-lès-Louvres');
  expect(matchCommune(louvres, 'Paris')).toBeNull();
  expect(matchCommune(parseCommunes(raw), '')?.name).toBe('Saint-Joseph');
  expect(parseCommunes({ erreur: 1 })).toEqual([]);
  expect(parseCommunes([{ nom: 'X' }])).toEqual([]);
});
