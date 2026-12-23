export const profileUrl = (origin: string, ref: string) => `${origin}/blade/profil/${encodeURIComponent(ref)}`;

/** Agenda ouvert : au moins une plage hebdomadaire ou une date ouverte (réponse de blade_agenda_hours). */
export function agendaOpen(hours: unknown): boolean {
  const h = (hours ?? {}) as { rules?: unknown[]; overrides?: { is_available?: boolean }[] };
  return !!h.rules?.length || !!h.overrides?.some(o => o.is_available === true);
}
