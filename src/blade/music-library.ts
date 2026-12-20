export type Track = { id: string; title: string; artist: string; license: string; file: string };

// Morceaux de Kevin MacLeod (incompetech.com), licence CC BY 4.0 : https://creativecommons.org/licenses/by/4.0/
// Fichiers modifiés : coupés à la première minute, sans réencodage. Le crédit s’affiche sous la vidéo.
const MACLEOD = { artist: 'Kevin MacLeod', license: 'CC BY 4.0, extrait' } as const;

export const MUSIC_LIBRARY: readonly Track[] = [
  { id: 'wepa', title: 'Wepa', ...MACLEOD, file: '/music/wepa.mp3' },
  { id: 'chillin-hard', title: 'Chillin Hard', ...MACLEOD, file: '/music/chillin-hard.mp3' },
  { id: 'slow-jam', title: 'Slow Jam', ...MACLEOD, file: '/music/slow-jam.mp3' },
  { id: 'laser-groove', title: 'Laser Groove', ...MACLEOD, file: '/music/laser-groove.mp3' },
  { id: 'funky-chunk', title: 'Funky Chunk', ...MACLEOD, file: '/music/funky-chunk.mp3' },
  { id: 'disco-lounge', title: 'Disco Lounge', ...MACLEOD, file: '/music/disco-lounge.mp3' },
  { id: 'got-funk', title: 'Got Funk', ...MACLEOD, file: '/music/got-funk.mp3' },
];
