// Catégories de prestations créées par chaque prestataire (pur, testable sans Supabase).
export type ServiceCategory = { id: string; name: string; position?: number };
export type ServiceGroup<S> = { id: string | null; name: string | null; services: S[] };

export const CATEGORY_NAME_MAX = 60;
export const CATEGORY_LIMIT = 30;
export const OTHER_GROUP = 'Autres prestations';

/** Nom de catégorie nettoyé, ou null s'il est vide ou trop long. */
export function cleanCategoryName(name: string): string | null {
  const n = name.trim().replace(/\s+/g, ' ');
  return n.length >= 1 && n.length <= CATEGORY_NAME_MAX ? n : null;
}

/**
 * Regroupe les prestations par catégorie, dans l'ordre des catégories, en gardant l'ordre des prestations.
 * Sans catégorie utilisée, un seul groupe sans nom : la page s'affiche comme avant.
 * Les prestations sans catégorie (ou d'une catégorie inconnue) finissent dans « Autres prestations ».
 */
export function groupServices<S extends { category_id?: string | null }>(services: S[], categories: ServiceCategory[] | null | undefined): ServiceGroup<S>[] {
  const known = new Map((categories ?? []).map(c => [c.id, c]));
  const used = (categories ?? []).filter(c => services.some(s => s.category_id === c.id));
  if (!used.length) return services.length ? [{ id: null, name: null, services }] : [];
  const groups: ServiceGroup<S>[] = used.map(c => ({ id: c.id, name: c.name, services: services.filter(s => s.category_id === c.id) }));
  const rest = services.filter(s => !s.category_id || !known.has(s.category_id));
  if (rest.length) groups.push({ id: null, name: OTHER_GROUP, services: rest });
  return groups;
}

/** Déplace l'élément d'index i de delta places (−1 vers le haut, +1 vers le bas). */
export function moveItem<T>(list: T[], i: number, delta: number): T[] {
  const j = i + delta;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list;
  const next = list.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export const servicesCount = (n: number) => `${n} prestation${n > 1 ? 's' : ''}`;

/** Comme groupServices, mais garde les catégories vides : le pro doit pouvoir y ajouter une prestation. */
export function groupsForEditor<S extends { category_id?: string | null }>(services: S[], categories: ServiceCategory[] | null | undefined): ServiceGroup<S>[] {
  if (!categories?.length) return services.length ? [{ id: null, name: null, services }] : [];
  const ids = new Set(categories.map(c => c.id));
  const groups: ServiceGroup<S>[] = categories.map(c => ({ id: c.id, name: c.name, services: services.filter(s => s.category_id === c.id) }));
  const rest = services.filter(s => !s.category_id || !ids.has(s.category_id));
  return rest.length ? [...groups, { id: null, name: OTHER_GROUP, services: rest }] : groups;
}

// Mêmes bornes que la fiche prestation (serviceSchema) et la base.
const MAIN = [1, 1440] as const, ON_SITE = [5, 600] as const;
/** Une durée spécifique sur place est la seule utilisée quand le pro ne travaille que sur place. */
export const usesOnSite = (s: { duration_domicile_minutes?: number | null }, fixed: string | null | undefined) => fixed === 'domicile' && s.duration_domicile_minutes != null;
/** Durées à enregistrer d'après la saisie, ou null si elle est invalide. `main` : durée à domicile ou unique ; `onSite` : vide = la même. */
export function durationPatch(s: { duration_minutes: number; duration_domicile_minutes?: number | null }, fixed: string | null | undefined, main: string, onSite: string) {
  const read = (v: string, [min, max]: readonly [number, number]) => { const n = Number(v); return v.trim() && Number.isInteger(n) && n >= min && n <= max ? n : null; };
  const own = usesOnSite(s, fixed);
  const m = read(main, own ? ON_SITE : MAIN), o = onSite.trim() ? read(onSite, ON_SITE) : null;
  if (m === null || (!fixed && onSite.trim() && o === null)) return null;
  if (own) return { duration_minutes: s.duration_minutes, duration_domicile_minutes: m };
  return fixed ? { duration_minutes: m } : { duration_minutes: m, duration_domicile_minutes: o };
}
