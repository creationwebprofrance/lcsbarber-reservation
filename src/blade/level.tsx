// Niveau du prestataire : lecture publique, choix par le pro, correction par le superadmin.
// Tant que supabase/staged/niveau-prestataire n'est pas appliquée, rien ne s'affiche.
import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { LEVELS, LEVEL_KEYS, LEVEL_HINTS, cleanLevels, levelOf, type Level } from './level-model';

const db = supabase as SupabaseClient;
/** null = le serveur ne connaît pas encore les niveaux (ou ne répond pas). */
type Levels = Record<string, Level> | null;
// Le superadmin lit aussi les comptes masqués : la mémoire est donc propre à chaque compte connecté.
let cache: { user: string; levels: Promise<Levels> } | null = null;
async function loadLevels(): Promise<Levels> {
  const { data: { session } } = await db.auth.getSession();
  const user = session?.user.id ?? '';
  if (cache?.user !== user) cache = { user, levels: Promise.resolve(db.rpc('blade_provider_levels')).then(({ data, error }) => {
    if (error) return null;
    return cleanLevels(data);
  }, () => null) };
  return cache.levels;
}
/** null = réglage pas encore disponible sur le serveur. */
export async function myLevel(): Promise<{ level: Level | null } | null> {
  const { data, error } = await db.rpc('blade_my_level');
  return error ? null : { level: levelOf(data) };
}
/** Sans identifiant : son propre niveau. Avec : réservé au superadmin (contrôlé par le serveur). */
export async function setLevel(level: Level | null, provider?: string) {
  const { error } = await db.rpc('blade_set_level', { p_level: level, p_provider: provider ?? null });
  if (error) throw new Error('Niveau non enregistré. Réessaie.');
  cache = null;
}
export function useLevels(refresh = 0) {
  const [state, setState] = useState<Levels>(null);
  useEffect(() => { let alive = true; void loadLevels().then(l => { if (alive) setState(l); }).catch(() => undefined); return () => { alive = false; }; }, [refresh]);
  return state;
}
export function LevelBadge({ provider }: { provider: string }) {
  const level = useLevels()?.[provider];
  return level ? <span className="blade-level" title="Niveau d’expérience">Niveau {LEVELS[level].toLowerCase()}</span> : null;
}
export function LevelChoice({ value, onChange }: { value: Level | null; onChange: (l: Level | null) => void }) {
  return <fieldset className="blade-trades" aria-label="Ton niveau">
    {LEVEL_KEYS.map(k => <label key={k} className="blade-checkbox"><input type="radio" name="blade-level" checked={value === k} onChange={() => onChange(k)}/><span>{LEVELS[k]}<small className="blade-level-hint">{LEVEL_HINTS[k]}</small></span></label>)}
    <label className="blade-checkbox"><input type="radio" name="blade-level" checked={value === null} onChange={() => onChange(null)}/>Ne pas l’afficher</label>
  </fieldset>;
}
/** Superadmin : corrige le niveau affiché d'un prestataire. */
export function AdminLevel({ provider, name }: { provider: string; name: string }) {
  const [refresh, setRefresh] = useState(0);
  const all = useLevels(refresh), saved = all?.[provider] ?? null;
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const change = async (level: Level | null) => {
    setBusy(true); setError('');
    try { await setLevel(level, provider); setRefresh(n => n + 1); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  if (!all) return null;
  return <label className="blade-field"><span>Niveau</span><select aria-label={`Niveau de ${name}`} value={saved ?? ''} disabled={busy} onChange={e => void change(levelOf(e.target.value))}>
    <option value="">Non indiqué</option>{LEVEL_KEYS.map(k => <option key={k} value={k}>{LEVELS[k]}</option>)}
  </select>{error && <small role="alert" className="blade-form-error">{error}</small>}</label>;
}
