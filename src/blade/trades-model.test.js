import { describe, expect, test } from 'bun:test';
import { cleanTrades, heroTradeOf, matchesTrade, tradeOfTab, SEARCH_TRADE_TABS } from './trades-model';

describe('métiers des prestataires', () => {
  test('les onglets de recherche correspondent aux métiers', () => {
    expect(SEARCH_TRADE_TABS.map(tradeOfTab)).toEqual([null, 'barber', 'coiffure', 'locks']);
    expect(tradeOfTab('inconnu')).toBeNull();
  });
  test('valeurs nettoyées comme sur le serveur', () => {
    expect(cleanTrades(['locks', 'barber', 'locks', 'x'])).toEqual(['barber', 'locks']);
    expect(cleanTrades(null)).toEqual([]);
  });
  test('filtre : « Tous » montre tout, sinon il faut le métier', () => {
    expect(matchesTrade([], null)).toBe(true);
    expect(matchesTrade(undefined, 'barber')).toBe(false);
    expect(matchesTrade(['barber'], 'barber')).toBe(true);
    expect(matchesTrade(['barber'], 'locks')).toBe(false);
  });
});

test('heroTradeOf : premier métier déclaré, barber par défaut', () => {
  expect(heroTradeOf(['locks', 'coiffure'])).toBe('coiffure');
  expect(heroTradeOf(['locks'])).toBe('locks');
  expect(heroTradeOf([])).toBe('barber');
  expect(heroTradeOf(null)).toBe('barber');
  expect(heroTradeOf(['wigs'])).toBe('barber');
});
