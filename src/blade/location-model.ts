// Localisation d'un pro : code postal puis commune officielle, pour ne pas confondre les villes de même nom
// (Saint-Joseph existe en Martinique, à La Réunion, dans la Loire et dans la Manche).
// Source : geo.api.gouv.fr (service public gratuit, sans clé). Seul le code postal y est envoyé.
export type Commune = { name: string; dept: string; deptName: string; lat: number; lng: number };

/** « Louvres 95380 », « 95380 Louvres » ou « Saint-Joseph (Martinique) 97212 » → nom de commune et code postal. */
export function parseCity(value: string | null | undefined): { name: string; cp: string } {
  const text = (value ?? '').trim();
  const cp = /(?:^|\s)(\d{5})(?=\s|$)/.exec(text)?.[1] ?? '';
  return { name: text.replace(cp, ' ').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim(), cp };
}
/** Texte enregistré et affiché. Hors métropole, le territoire est écrit en toutes lettres. */
export const cityValue = (c: Commune, cp: string) => `${c.name}${/^9[78]/.test(c.dept) && c.deptName !== c.name ? ` (${c.deptName})` : ''} ${cp}`;

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\bste\b/g, 'sainte').replace(/\bst\b/g, 'saint').trim();
/** Commune du code postal : la seule possible, sinon celle qui porte ce nom. */
export function matchCommune(list: Commune[], name: string): Commune | null {
  return list.find(c => plain(c.name) === plain(name)) ?? (list.length === 1 ? list[0] : null);
}
export function parseCommunes(raw: unknown): Commune[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(r => {
    const [lng, lat] = r?.centre?.coordinates ?? [];
    if (typeof r?.nom !== 'string' || typeof lat !== 'number' || typeof lng !== 'number') return [];
    return [{ name: r.nom, dept: String(r.departement?.code ?? ''), deptName: String(r.departement?.nom ?? ''), lat, lng }];
  }).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

const cache = new Map<string, Promise<Commune[]>>();
/** Communes d'un code postal. Rejette si le service ne répond pas ; un échec n'est jamais gardé. */
export function communesOf(cp: string): Promise<Commune[]> {
  const hit = cache.get(cp);
  if (hit) return hit;
  const p = fetch(`https://geo.api.gouv.fr/communes?codePostal=${encodeURIComponent(cp)}&fields=nom,centre,departement`, { signal: AbortSignal.timeout(8000), referrerPolicy: 'no-referrer' })
    .then(async r => { if (!r.ok) throw new Error('communes'); return parseCommunes(await r.json()); });
  cache.set(cp, p);
  p.catch(() => cache.delete(cp));
  return p;
}
