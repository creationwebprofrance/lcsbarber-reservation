// Le build ne publie que les URL disponibles, sans requêtes 404 en attendant Runway.
const pictures = {
  chair: '/blade/relook/hero-objet.webp',
  scissors: '/blade/relook/flottant-1.webp',
  clipper: '/blade/relook/flottant-2.webp',
  comb: '/blade/relook/flottant-3.webp',
  razor: '/blade/relook/flottant-4.webp',
} as const;

// Vite vérifie ces deux formats au démarrage et à la compilation.
const png = (path: string) => path.replace(/\.webp$/, '.png');
const paths = { ...pictures, video: '/blade/relook/hero-video.mp4' };
export const relookPaths = [...Object.values(paths), ...Object.values(pictures).map(png)];

declare const __RELOOK_FILES__: string[];
export function relookAsset(key: keyof typeof paths) {
  const path = paths[key];
  if (__RELOOK_FILES__.includes(path)) return path;
  if (key !== 'video' && __RELOOK_FILES__.includes(png(path))) return png(path);
}
