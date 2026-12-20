export const SIGNED_SECONDS = 7 * 86400;
type Entry = { url: string; expiresAt: number };

export function planUrls(paths: string[], cache: ReadonlyMap<string, Entry>, now: number) {
  const expired: string[] = [];
  const refresh: string[] = [];
  const urls: Record<string, string> = {};
  for (const [path, entry] of cache) {
    if (entry.expiresAt <= now) expired.push(path);
  }
  for (const path of new Set(paths)) {
    const entry = cache.get(path);
    if (entry && entry.expiresAt > now + 86400000) urls[path] = entry.url;
    else refresh.push(path);
  }
  return { urls, refresh, expired };
}

const prefix = 'blade:provider-media:';
const memory = new Map<string, Entry>();
let loaded = false;

export function readUrls(paths: string[], now: number) {
  if (!loaded) {
    loaded = true;
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(prefix)) continue;
        try {
          const entry = JSON.parse(localStorage.getItem(key) ?? 'null');
          if (typeof entry?.url === 'string' && entry.url && Number.isFinite(entry.expiresAt)) {
            memory.set(key.slice(prefix.length), entry);
            continue;
          }
        } catch { /* Entrée illisible. */ }
        localStorage.removeItem(key);
      }
    } catch { /* Stockage local indisponible. */ }
  }
  const plan = planUrls(paths, memory, now);
  for (const path of plan.expired) {
    memory.delete(path);
    try { localStorage.removeItem(prefix + path); } catch { /* Mémoire seule. */ }
  }
  return plan;
}

export function saveUrl(path: string, url: string, issuedAt: number) {
  const entry = { url, expiresAt: issuedAt + SIGNED_SECONDS * 1000 };
  memory.set(path, entry);
  try { localStorage.setItem(prefix + path, JSON.stringify(entry)); } catch { /* Quota ou stockage bloqué. */ }
}
