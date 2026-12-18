import { expect, test } from 'bun:test';
import { fitWithin, MAX_SIDE } from '../lib/compress-image';

test('une grande photo est réduite à 2000 px en gardant ses proportions', () => {
  expect(fitWithin(4032, 3024, MAX_SIDE.gallery)).toEqual({ width: 2000, height: 1500 });
  expect(fitWithin(3000, 4000, MAX_SIDE.logo)).toEqual({ width: 600, height: 800 });
});

test('une petite photo n’est jamais agrandie', () => {
  expect(fitWithin(640, 480, MAX_SIDE.gallery)).toEqual({ width: 640, height: 480 });
});
