import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { parsePrice, priceText, rangePrices } from './price-label.ts';

test('un montant simple ne laisse aucun libellé', () => {
  for (const [text, price] of [['30',30], [' 30 € ',30], ['30,50',30.5], ['30.50 EUR',30.5],
    ['1 200 €',1200], ['1\u00a0200 euros',1200], ['10\u202f000€',10000], ['0',0]]) {
    assert.deepEqual(parsePrice(text), { price, price_label: null });
  }
});

test('plage, puis montant en euros, puis premier nombre', () => {
  for (const text of ['À partir de 30 €', '30 à 50 €', '30-50 €', 'entre 30 et 50 €',
    '30 € – 50 €', '2 personnes : 30 euros', '2 coupes à 30EUR', '30 pour 2']) {
    assert.deepEqual(parsePrice(text), { price: 30, price_label: text });
  }
  assert.equal(parsePrice('Dès 1 200,50 €').price, 1200.5);
  assert.deepEqual(parsePrice(' Sur\t  de\u0000vis\n'), { price: 0, price_label: 'Sur devis' });
});

test('saisie vide, négative, trop longue ou trop chère', () => {
  for (const text of ['', ' \t', '-30', '- 30,50 €', '−2 eur', '10 001', 'Dès 10000,01 €', 'x'.repeat(61), '9'.repeat(100000)]) {
    assert.equal(parsePrice(text), null);
  }
  assert.equal(parsePrice('é'.repeat(60)).price, 0);
});

test('affichage et fourchettes distinguent gratuit et sur devis', () => {
  const quote = parsePrice('Sur devis');
  assert.equal(priceText(quote), 'Sur devis');
  assert.equal(priceText({ price: 30.5 }), '30,5 €');
  assert.deepEqual(rangePrices([quote, parsePrice('0'), parsePrice('Dès 30 €')]), [0, 30]);
  assert.deepEqual(rangePrices([quote]), []);
});
