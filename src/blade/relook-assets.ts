// Le build ne publie que les URL disponibles, sans requêtes 404 en attendant Runway.
export const relookPaths = {
  chair: '/blade/relook/hero-objet.webp',
  scissors: '/blade/relook/flottant-1.webp',
  clipper: '/blade/relook/flottant-2.webp',
  comb: '/blade/relook/flottant-3.webp',
  razor: '/blade/relook/flottant-4.webp',
  video: '/blade/relook/hero-video.mp4',
} as const;

declare const __RELOOK_FILES__: string[];
export function relookAsset(key: keyof typeof relookPaths) {
  const path = relookPaths[key];
  return __RELOOK_FILES__.includes(path) ? path : undefined;
}
