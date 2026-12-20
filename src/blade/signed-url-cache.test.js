import { expect, test } from 'bun:test';
import { planUrls, SIGNED_SECONDS } from './signed-url-cache';

const day = 86400000;
const now = 10 * day;

test('réutilise au-delà de 24 h et déduplique les demandes', () => {
  expect(SIGNED_SECONDS).toBe(604800);
  const cache = new Map([
    ['ok', { url: 'stable', expiresAt: now + day + 1 }],
    ['limite', { url: 'ancienne', expiresAt: now + day }],
    ['court', { url: 'ancienne', expiresAt: now + 1 }],
  ]);
  expect(planUrls(['ok', 'limite', 'court', 'absent', 'absent'], cache, now))
    .toEqual({ urls: { ok: 'stable' }, refresh: ['limite', 'court', 'absent'], expired: [] });
});

test('purge aussi les liens expirés non demandés', () => {
  const cache = new Map([
    ['fin', { url: 'a', expiresAt: now }],
    ['ancien', { url: 'b', expiresAt: now - 1 }],
    ['autre', { url: 'c', expiresAt: now + 1 }],
  ]);
  expect(planUrls(['fin'], cache, now)).toEqual({ urls: {}, refresh: ['fin'], expired: ['fin', 'ancien'] });
  expect(cache.size).toBe(3);
});
