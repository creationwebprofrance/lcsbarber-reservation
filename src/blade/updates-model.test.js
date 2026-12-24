import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { freshUpdates, PRO_UPDATES, splitAnnouncement, suggestAnnouncement } from './updates-model.ts';
import { announcementEmail } from '../../supabase/functions/_shared/blade-announcement.ts';

const site = 'https://blade-hairstyle.com/blade';

test('suggestion vide ou individuelle', () => {
  assert.deepEqual(suggestAnnouncement([]), { title: '', body: '' });
  const first = PRO_UPDATES[0];
  const draft = suggestAnnouncement([first]);
  assert.equal(draft.title, first.title);
  assert.ok(draft.body.endsWith('\n\n• ' + first.title + '\n' + first.text + '\n' + site + '/pro/prestations'));
});

test('suggestion groupée dans l’ordre et limites', () => {
  const { title, body } = suggestAnnouncement(PRO_UPDATES);
  assert.equal(title, 'Du nouveau sur BLADE : 10 nouveautés pour toi');
  assert.deepEqual(body.split('\n\n').slice(1), PRO_UPDATES.map(u =>
    '• ' + u.title + '\n' + u.text + '\nhttps://blade-hairstyle.com' + u.path));
  const long = suggestAnnouncement([{ ...PRO_UPDATES[0], title: 'a'.repeat(121), text: 'b'.repeat(3200) }]);
  assert.ok(long.title.length <= 120 && long.body.length <= 3000);
  assert.ok(long.body.endsWith(site + '/pro/prestations'));
  const many = suggestAnnouncement(Array(60).fill(PRO_UPDATES[0]));
  assert.ok(many.body.length <= 3000 && many.body.endsWith(site + '/pro/prestations'));
  assert.equal(many.title, 'Du nouveau sur BLADE : ' + (many.body.split('\n\n').length - 1) + ' nouveautés pour toi');
});

test('filtre inclusif au jour de la dernière annonce', () => {
  const old = { ...PRO_UPDATES[0], date: '2026-12-22' };
  const list = [...PRO_UPDATES, old];
  assert.deepEqual(freshUpdates(list, null), list);
  assert.deepEqual(freshUpdates(list, '2026-12-23T22:15:00Z'), PRO_UPDATES);
  assert.deepEqual(freshUpdates(list, '2026-12-24'), PRO_UPDATES.slice(0, 2));
  assert.deepEqual(freshUpdates(list, '2026-12-25'), []);
});

test('e-mail sobre, contenu échappé et retours à la ligne', () => {
  const { subject, html } = announcementEmail({
    name: 'A & "B"', title: 'Nouveautés', body: "<script>'test'</script>\nSuite\n\nFin",
  }, site);
  assert.equal(subject, 'Nouveautés');
  assert.ok(html.includes('Bonjour A &amp; &quot;B&quot;,'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('<p>&lt;script&gt;&#39;test&#39;&lt;/script&gt;<br>Suite</p>'));
  assert.ok(html.includes('<p>Fin</p>'));
  assert.ok(html.includes('href="' + site + '/pro/profil"'));
});

test('seuls les liens HTTPS du domaine exact sont transformés', () => {
  const url = site + '/pro?a=1&b=2';
  const external = 'https://exemple.fr/ https://blade-hairstyle.com.exemple.fr/a http://blade-hairstyle.com/a https://blade-hairstyle.com@exemple.fr/a';
  const body = external + '\n' + url + '.';
  const { html } = announcementEmail({ name: 'A', title: 'Test', body }, site);
  assert.ok(html.includes(external));
  assert.ok(html.includes('href="' + site + '/pro?a=1&amp;b=2"'));
  assert.equal(html.match(/<a /g).length, 2);
});

test('le découpage conserve la ponctuation et chaque ligne', () => {
  const body = 'Ouvre (' + site + '/pro).\n' + site + '/pro/prestations\nFin';
  const parts = splitAnnouncement(body);
  assert.equal(parts.map(p => p.text).join(''), body);
  assert.deepEqual(parts.filter(p => p.link).map(p => p.text), [site + '/pro', site + '/pro/prestations']);
});
