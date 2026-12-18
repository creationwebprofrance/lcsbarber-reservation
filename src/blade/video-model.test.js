import { expect, test } from 'bun:test';
import { videoFeed, videoUrl } from './video-model';

const videos = ['a/1.mp4', 'b/2.mov', 'a/3.webm'].map(path => ({ kind: 'video', path }));
const items = [{ kind: 'image', path: 'b/4.jpg' }, ...videos, videos[1]];
test('commence au média demandé et revient au début sans doublon', () => {
  expect(videoFeed(items, 'b/2.mov')).toEqual([videos[1], videos[2], videos[0]]);
  expect(videoUrl('b/2.mov')).toBe('/blade/videos?v=b%2F2.mov');
});
test('un lien absent, périmé ou une photo conserve l’ordre public', () => {
  for (const id of [null, 'inconnu', 'b/4.jpg', 'a/1.mp4']) expect(videoFeed(items, id)).toEqual(videos);
  expect(videoFeed([], null)).toEqual([]);
});
