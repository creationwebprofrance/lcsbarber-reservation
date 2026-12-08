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
