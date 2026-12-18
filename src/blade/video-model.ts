export const videoUrl = (path: string) => '/blade/videos?v=' + encodeURIComponent(path);

// Le chemin de stockage, jamais l’URL signée temporaire, identifie la vidéo.
export function videoFeed<T extends { kind: string; path: string }>(items: T[], requested: string | null) {
  const seen = new Set<string>();
  const videos = items.filter(item => {
    if (item.kind !== 'video' || !item.path || seen.has(item.path)) return false;
    seen.add(item.path);
    return true;
  });
  const start = videos.findIndex(item => item.path === requested);
  return start > 0 ? [...videos.slice(start), ...videos.slice(0, start)] : videos;
}
