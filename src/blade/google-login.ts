/**
 * Connexion Google directe : l'écran de Google affiche blade-hairstyle.com et non l'adresse technique de Supabase.
 * Google renvoie un jeton d'identité signé à /connexion-google, que Supabase vérifie et échange contre une session.
 */
export const GOOGLE_CLIENT_ID = '643875544885-7usesq7ss5hacngmj0r0vvfnckd5g7pm.apps.googleusercontent.com'; // identifiant public
export const GOOGLE_RETURN_PATH = '/connexion-google';
/** Seule adresse déclarée chez Google ; ailleurs (localhost, aperçus), la connexion passe encore par Supabase. */
export const GOOGLE_ORIGIN = 'https://blade-hairstyle.com';
/** Désactivée tant que Google n'a pas appliqué partout la nouvelle adresse de retour (erreur redirect_uri_mismatch). */
const DIRECT_LOGIN: boolean = false;
const PENDING_KEY = 'blade-google-login:';
const MAX_AGE = 15 * 60_000;

export type GooglePending = { state: string; nonce: string; next: string; at: number };

/** Chemin interne uniquement : jamais de redirection vers un autre site. */
export const internalPath = (path: unknown) =>
  typeof path === 'string' && /^\/(?![/\\])[^\\\s]*$/.test(path) ? path : '/blade';

export function googleAuthUrl(state: string, hashedNonce: string) {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID, redirect_uri: GOOGLE_ORIGIN + GOOGLE_RETURN_PATH, response_type: 'id_token',
    scope: 'openid email profile', nonce: hashedNonce, state,
  })}`;
}

export type GoogleReturn = { token: string; nonce: string; next: string } | { error: 'cancelled' | 'invalid'; next: string };

/** Lit le retour de Google. Le jeton n'est accepté que si la demande est partie de ce navigateur, il y a moins de 15 minutes. */
export function readGoogleReturn(hash: string, stored: string | null, now: number): GoogleReturn {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  let pending: Partial<GooglePending> | null = null;
  try { pending = JSON.parse(stored ?? 'null'); } catch { /* demande illisible */ }
  const next = internalPath(pending?.next);
  if (!pending?.state || !pending.nonce || params.get('state') !== pending.state
    || !(now - Number(pending.at) >= 0 && now - Number(pending.at) < MAX_AGE)) return { error: 'invalid', next };
  if (params.get('error')) return { error: params.get('error') === 'access_denied' ? 'cancelled' : 'invalid', next };
  const token = params.get('id_token');
  return token ? { token, nonce: pending.nonce, next } : { error: 'invalid', next };
}

/** Sort la demande qui correspond à ce retour : elle ne sert qu'une fois, et celles des autres onglets restent. */
export function takePending(hash: string, storage: Storage) {
  const key = PENDING_KEY + (new URLSearchParams(hash.replace(/^#/, '')).get('state') ?? '');
  const stored = storage.getItem(key);
  storage.removeItem(key);
  return stored;
}

/** Retire les demandes abandonnées. */
function dropExpired(storage: Storage, now: number) {
  for (const key of Object.keys(storage).filter(k => k.startsWith(PENDING_KEY))) {
    let at = 0;
    try { at = Number(JSON.parse(storage.getItem(key) ?? '{}').at); } catch { /* illisible : retirée */ }
    if (!(now - at < MAX_AGE)) storage.removeItem(key);
  }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const sha256 = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

/** Lance la connexion Google puis revient sur `next`. */
export async function startGoogleLogin(next: string): Promise<{ error: { message: string } | null }> {
  if (DIRECT_LOGIN && window.location.origin === GOOGLE_ORIGIN) {
    try {
      const pending: GooglePending = { state: random(), nonce: random(), next: internalPath(next), at: Date.now() };
      const url = googleAuthUrl(pending.state, await sha256(pending.nonce));
      dropExpired(localStorage, pending.at);
      localStorage.setItem(PENDING_KEY + pending.state, JSON.stringify(pending));
      // Retour arrière depuis Google : la page restaurée garderait son bouton désactivé.
      window.addEventListener('pageshow', e => { if (e.persisted) window.location.reload(); }, { once: true });
      window.location.assign(url);
      return { error: null };
    } catch { /* stockage indisponible : passage par Supabase */ }
  }
  const { supabase } = await import('@/integrations/supabase/client');
  return supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin + internalPath(next) } });
}
