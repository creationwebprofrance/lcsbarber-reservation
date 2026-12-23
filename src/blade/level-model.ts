// Niveau d'expérience d'un prestataire (pur, testable sans Supabase). Le serveur (blade_set_level) refait le contrôle.
export const LEVELS = { debutant: 'Débutant', intermediaire: 'Intermédiaire', confirme: 'Confirmé' } as const;
export type Level = keyof typeof LEVELS;
export const LEVEL_KEYS = Object.keys(LEVELS) as Level[];
export const LEVEL_HINTS: Record<Level, string> = {
  debutant: 'Tu te formes ou tu débutes', intermediaire: 'Tu maîtrises les prestations courantes', confirme: 'Tu as une solide expérience',
};
export const levelOf = (value: unknown): Level | null => LEVEL_KEYS.find(k => k === value) ?? null;
/** Réponse du serveur ({ id: niveau }) réduite aux valeurs connues. */
export function cleanLevels(raw: unknown): Record<string, Level> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([id, v]) => { const l = levelOf(v); return l ? [[id, l]] : []; }));
}
