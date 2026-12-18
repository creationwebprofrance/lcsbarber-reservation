import { expect, test } from 'bun:test';
import { mediaEmail } from '../../supabase/functions/_shared/blade-media-email.ts';

const site = 'https://example.test/blade';
test('commentaire échappé, 280 caractères Unicode et liens vers le fil et les réglages', () => {
  const { subject, html } = mediaEmail(site, {
    author: 'Léo\r\n', body: '<b>' + '🙂'.repeat(277) + 'suite', path: 'a/b.mp4',
  });
  expect(subject).toBe('Léo a commenté ta vidéo');
  expect(html.includes('&lt;b&gt;' + '🙂'.repeat(277) + ' »')).toBe(true);
  expect(html.includes('suite')).toBe(false);
  expect(html.includes('href="' + site + '/videos?v=a%2Fb.mp4"')).toBe(true);
  expect(html.includes('next=%2Fblade%2Fpro%2Femails')).toBe(true);
});

test('résumé limité à cinq liens vidéo et période exacte', () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ path: i + '.mov', likes: 1 }));
  const digest = mediaEmail(site, { people: 12, yesterday: true, items });
  expect(digest.subject).toBe('12 personnes ont aimé tes vidéos hier');
  expect(digest.html.split('href="' + site + '/videos').length).toBe(6);
  expect(mediaEmail(site, { people: 1, yesterday: false, items }).subject).toBe('1 personne a aimé tes vidéos');
});
