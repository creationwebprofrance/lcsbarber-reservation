import { expect, test } from 'bun:test';
import { clipBounds, gallerySettings, loopTarget, moveBound, uploadBatch, validSettings } from './media-settings';

test('validation des champs facultatifs et du format de piste', () => {
  for (const settings of [{}, { muted: false }, { music: 'a-1' }, { start: 5 }, { end: 60 }, { start: 1, end: 61 }])
    expect(validSettings(settings)).toBe(true);
  for (const settings of [null, [], { start: -1 }, { start: '1' }, { start: NaN }, { end: Infinity },
    { end: 0 }, { start: 1, end: 1 }, { end: 60.01 }, { muted: 1 }, { music: 'A' }, { music: '../audio' },
    { music: 'x'.repeat(41) }, { music: '' }, { url: 'test' }]) expect(validSettings(settings)).toBe(false);
});

test('bornes limitées au fichier et à une minute', () => {
  expect(clipBounds(100)).toEqual({ start: 0, end: 60 });
  expect(clipBounds(100, { start: 22 })).toEqual({ start: 22, end: 82 });
  expect(clipBounds(12, { start: 3, end: 20 })).toEqual({ start: 3, end: 12 });
  expect(clipBounds(12, { start: 13 })).toEqual({ start: 0, end: 12 });
  expect(clipBounds(NaN)).toEqual({ start: 0, end: 0 });
});

test('boucle sur un intervalle fermé au début et ouvert à la fin', () => {
  const clip = { start: 5, end: 9 };
  expect([4, 5, 8.999, 9, 20].map(t => loopTarget(t, clip))).toEqual([5, null, null, 5, 5]);
  expect(loopTarget(0, clipBounds(0))).toBeNull();
});

test('les deux curseurs gardent un passage valide même en se croisant', () => {
  expect(validSettings({ start: 1.029, end: 61.029 })).toBe(true);
  for (const length of [0.05, 2, 60, 192.5789]) {
    let clip = clipBounds(length);
    for (const side of ['end', 'start', 'end']) {
      for (const t of [-1, 0, 0.1, 13.987, 60.222, 130, 300]) {
        clip = moveBound(clip, side, t, length);
        expect(validSettings(clip)).toBe(true);
        expect(clip.end).toBeLessThanOrEqual(length);
      }
    }
  }
});

test('seuls les réglages valides des médias conservés restent', () => {
  expect(gallerySettings(['a','c'], { a: { muted: true }, b: {}, c: { start: -1 } })).toEqual({ a: { muted: true } });
});

test('envois successifs, un refus libère la place et le treizième fichier ne part pas', async () => {
  const events = [];
  const result = await uploadBatch(['photo', 'refus', 'vidéo', 'surplus'], 10, async (file, i) => {
    events.push(i);
    await Promise.resolve();
    if (file === 'refus') throw Error();
    events.push(file);
  }, file => events.push(file));
  expect(events).toEqual([0, 'photo', 1, 'refus', 2, 'vidéo']);
  expect(result).toEqual({ added: 2, skipped: 1 });
});

