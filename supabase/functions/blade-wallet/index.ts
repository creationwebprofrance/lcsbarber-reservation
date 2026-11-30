// BLADE loyalty card in Google Wallet.
// - google_save (public, card code = bearer link): returns the signed "Add to Google Wallet" link, or url null
//   when Google Wallet is not configured, the code is unknown or the programme is paused.
// - google_sync (signed-in provider who owns the card): pushes the current balance to the Wallet object;
//   Google answers 404 when the client never added the card, which is not an error.
// Secrets (Supabase, never in the repository): GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_SERVICE_ACCOUNT (service account JSON).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { allowRequest } from '../_shared/rate-limit.ts';
import { GOOGLE_API, GOOGLE_SAVE_URL, GOOGLE_SCOPE, importServiceKey, issuerOk, loyaltyClass, loyaltyObjectState, saveClaims, signJwt, walletIds, type WalletCard } from '../_shared/blade-wallet.ts';

const ORIGIN = 'https://blade-hairstyle.com';
const Code = z.string().regex(/^[0-9a-f]{64}$/);
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('google_save'), code: Code }),
  z.object({ action: z.literal('google_sync'), code: Code }),
]);
const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

type Account = { client_email: string; private_key: string; token_uri?: string };
function googleConfig(): { issuer: string; account: Account } | null {
  const issuer = Deno.env.get('GOOGLE_WALLET_ISSUER_ID')?.trim() ?? '';
  const raw = Deno.env.get('GOOGLE_WALLET_SERVICE_ACCOUNT');
  if (!issuerOk(issuer) || !raw) return null;
  try {
    const a = JSON.parse(raw) as Account;
    return a.client_email && a.private_key ? { issuer, account: a } : null;
  } catch { return null; }
}

let keyCache: { pem: string; key: CryptoKey } | null = null;
const signingKey = async (pem: string) => { if (keyCache?.pem !== pem) keyCache = { pem, key: await importServiceKey(pem) }; return keyCache.key; };

let tokenCache: { token: string; exp: number } | null = null;
async function accessToken(a: Account): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.exp > now + 60) return tokenCache.token;
  const assertion = await signJwt({ iss: a.client_email, scope: GOOGLE_SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }, await signingKey(a.private_key));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  if (!r.ok) throw new Error(`Jeton Google refusé (${r.status})`);
  const j = await r.json() as { access_token: string; expires_in: number };
  tokenCache = { token: j.access_token, exp: now + (j.expires_in ?? 3600) };
  return j.access_token;
}

const patch = (token: string, path: string, body: unknown) => fetch(`${GOOGLE_API}/${path}`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return res({ error: 'Method not allowed' }, 405);
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return res({ error: 'Service indisponible' }, 503);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return res({ error: 'Requête invalide' }, 400);
  const input = parsed.data;
  const db = createClient(url, key, { auth: { persistSession: false } });
  const cfg = googleConfig();

  try {
    if (input.action === 'google_save') {
      if (!cfg) return res({ url: null, reason: 'not_configured' });
      if (!(await allowRequest(req, 'wallet-save', 30, 60))) return res({ error: 'Trop de demandes, réessaie dans une minute.' }, 429);
      const { data: card } = await db.rpc('blade_loyalty_public_card', { p_code: input.code });
      const c = card as WalletCard | null;
      if (!c || !c.program?.active) return res({ url: null, reason: 'unavailable' });
      const jwt = await signJwt(saveClaims(cfg.account.client_email, cfg.issuer, c, ORIGIN), await signingKey(cfg.account.private_key));
      return res({ url: `${GOOGLE_SAVE_URL}${jwt}` });
    }

    // google_sync: only the provider who owns the card.
    const token = req.headers.get('Authorization')?.replace(/^Bearer /, '');
    if (!token) return res({ error: 'Unauthorized' }, 401);
    const { data: { user }, error: authError } = await db.auth.getUser(token);
    if (authError || !user) return res({ error: 'Unauthorized' }, 401);
    if (!cfg) return res({ synced: false, reason: 'not_configured' });
    if (!(await allowRequest(req, 'wallet-sync', 60, 60))) return res({ error: 'Trop de demandes, réessaie dans une minute.' }, 429);
    const { data: provider } = await db.from('blade_providers').select('id,status').eq('user_id', user.id).maybeSingle();
    if (!provider || provider.status !== 'active') return res({ error: 'Forbidden' }, 403);
    const { data: card } = await db.rpc('blade_loyalty_public_card', { p_code: input.code });
    const c = card as WalletCard | null;
    if (!c || c.provider_id !== provider.id) return res({ error: 'Forbidden' }, 403);
    const g = await accessToken(cfg.account);
    const ids = walletIds(cfg.issuer, c);
    const o = await patch(g, `loyaltyObject/${encodeURIComponent(ids.objectId)}`, loyaltyObjectState(c));
    if (o.status === 404) return res({ synced: false, reason: 'not_in_wallet' });
    if (!o.ok) { console.warn('blade-wallet object', o.status); return res({ synced: false, reason: 'google_error' }); }
    // Nom, couleur et nom du programme du pro peuvent avoir changé : on aligne la classe (sans bloquer).
    const { programName, issuerName, hexBackgroundColor } = loyaltyClass(cfg.issuer, c, ORIGIN);
    const k = await patch(g, `loyaltyClass/${encodeURIComponent(ids.classId)}`, { programName, issuerName, hexBackgroundColor });
    if (!k.ok && k.status !== 404) console.warn('blade-wallet class', k.status);
    return res({ synced: true });
  } catch (e) {
    console.error('blade-wallet', e instanceof Error ? e.message : e);
    return res({ error: 'Wallet indisponible pour le moment.' }, 502);
  }
});
