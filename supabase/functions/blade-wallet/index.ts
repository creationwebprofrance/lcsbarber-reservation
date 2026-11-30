// BLADE loyalty card in Google Wallet.
// - google_save (public, card code = bearer link): returns the signed "Add to Google Wallet" link, or url null
//   when Google Wallet is not configured, the code is unknown or the programme is paused.
// - google_sync (signed-in provider who owns the card): pushes the current balance to the Wallet object;
//   Google answers 404 when the client never added the card, which is not an error.
// - google_provider (the provider itself, or the superadmin with provider_id): after a programme change or a
//   provider status change, sets every card of that provider ACTIVE / INACTIVE (paused) / EXPIRED (provider not active).
// - google_expire (owning provider or superadmin): erasure request, the card's Wallet object becomes EXPIRED.
// Secrets (Supabase, never in the repository): GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_SERVICE_ACCOUNT (service account JSON).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { allowRequest } from '../_shared/rate-limit.ts';
import { GOOGLE_API, GOOGLE_SAVE_URL, GOOGLE_SCOPE, importServiceKey, issuerOk, loyaltyClass, loyaltyObjectState, saveClaims, signJwt, walletIds, walletState, type WalletCard } from '../_shared/blade-wallet.ts';

const ORIGIN = 'https://blade-hairstyle.com';
const Code = z.string().regex(/^[0-9a-f]{64}$/);
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('google_save'), code: Code }),
  z.object({ action: z.literal('google_sync'), code: Code }),
  z.object({ action: z.literal('google_provider'), provider_id: z.uuid().optional() }),
  z.object({ action: z.literal('google_expire'), card_id: z.uuid() }),
]);
const MAX_CARDS = 2000;
const clipName = (s: string) => (s ?? '').trim().slice(0, 60) || 'BLADE';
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

/** Marque durable posée chez Google par google_expire : les synchronisations suivantes ignorent l'objet. */
const ERASED = 'erased';
async function erased(token: string, objectId: string): Promise<boolean> {
  const r = await fetch(`${GOOGLE_API}/loyaltyObject/${encodeURIComponent(objectId)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return false;
  const o = await r.json().catch(() => null) as { accountId?: string } | null;
  return o?.accountId === ERASED;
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

    // Actions réservées aux comptes connectés.
    const token = req.headers.get('Authorization')?.replace(/^Bearer /, '');
    if (!token) return res({ error: 'Unauthorized' }, 401);
    const { data: { user }, error: authError } = await db.auth.getUser(token);
    if (authError || !user) return res({ error: 'Unauthorized' }, 401);
    if (!cfg) return res({ synced: false, reason: 'not_configured' });
    const { data: own } = await db.from('blade_providers').select('id,status').eq('user_id', user.id).maybeSingle();
    const { data: roles } = await db.from('user_roles').select('id').eq('user_id', user.id).eq('role', 'superadmin');
    const superadmin = !!roles?.length;

    if (input.action === 'google_sync') {
      // Le pro actif propriétaire de la carte, après un changement de points.
      if (!(await allowRequest(req, 'wallet-sync', 60, 60))) return res({ error: 'Trop de demandes, réessaie dans une minute.' }, 429);
      if (!own || own.status !== 'active') return res({ error: 'Forbidden' }, 403);
      const { data: card } = await db.rpc('blade_loyalty_public_card', { p_code: input.code });
      const c = card as WalletCard | null;
      if (!c || c.provider_id !== own.id) return res({ error: 'Forbidden' }, 403);
      const g = await accessToken(cfg.account);
      const ids = walletIds(cfg.issuer, c);
      if (await erased(g, ids.objectId)) return res({ synced: false, reason: 'erased' });
      const o = await patch(g, `loyaltyObject/${encodeURIComponent(ids.objectId)}`, loyaltyObjectState(c));
      if (o.status === 404) return res({ synced: false, reason: 'not_in_wallet' });
      if (!o.ok) { console.warn('blade-wallet object', o.status); return res({ synced: false, reason: 'google_error' }); }
      const { programName, issuerName, hexBackgroundColor } = loyaltyClass(cfg.issuer, c, ORIGIN);
      const k = await patch(g, `loyaltyClass/${encodeURIComponent(ids.classId)}`, { programName, issuerName, hexBackgroundColor });
      if (!k.ok && k.status !== 404) console.warn('blade-wallet class', k.status);
      return res({ synced: true });
    }

    if (input.action === 'google_provider') {
      // Après un changement de programme (le pro lui-même) ou de statut du pro (superadmin) :
      // toutes les cartes du pro passent ACTIVE, INACTIVE (programme en pause) ou EXPIRED (pro plus actif).
      if (!(await allowRequest(req, 'wallet-provider', 10, 60))) return res({ error: 'Trop de demandes, réessaie dans une minute.' }, 429);
      const pid = input.provider_id ?? own?.id;
      if (!pid || (pid !== own?.id && !superadmin)) return res({ error: 'Forbidden' }, 403);
      const { data: provider } = await db.from('blade_providers').select('id,status,display_name').eq('id', pid).maybeSingle();
      if (!provider) return res({ error: 'Forbidden' }, 403);
      const { data: program } = await db.from('blade_loyalty_programs').select('active,name,kind,points_per_visit,points_per_euro,rewards').eq('provider_id', pid).maybeSingle();
      if (!program) return res({ synced: 0 });
      const { data: cards } = await db.from('blade_loyalty_cards').select('id,points').eq('provider_id', pid).order('id').limit(MAX_CARDS);
      const state = walletState(provider.status === 'active', !!program.active);
      const g = await accessToken(cfg.account);
      const classId = walletIds(cfg.issuer, { id: pid, provider_id: pid }).classId;
      const k = await patch(g, `loyaltyClass/${encodeURIComponent(classId)}`, { programName: clipName(program.name), issuerName: clipName(provider.display_name ?? 'BLADE') });
      if (k.status === 404) return res({ synced: 0 });
      let synced = 0; const list = (cards ?? []) as { id: string; points: number }[];
      for (let i = 0; i < list.length; i += 5) {
        const done = await Promise.all(list.slice(i, i + 5).map(async c => {
          const objectId = walletIds(cfg.issuer, { id: c.id, provider_id: pid }).objectId;
          if (await erased(g, objectId)) return new Response(null, { status: 204 });
          return patch(g, `loyaltyObject/${encodeURIComponent(objectId)}`, loyaltyObjectState({ points: c.points, program: program as WalletCard['program'] }, state));
        }));
        synced += done.filter(r => r.ok).length;
      }
      return res({ synced, state });
    }

    // google_expire : demande d'effacement d'un client. La carte disparaît des cartes actives de son Wallet.
    if (!(await allowRequest(req, 'wallet-expire', 30, 60))) return res({ error: 'Trop de demandes, réessaie dans une minute.' }, 429);
    const { data: row } = await db.from('blade_loyalty_cards').select('id,provider_id').eq('id', input.card_id).maybeSingle();
    if (!superadmin && (!row || !own || row.provider_id !== own.id)) return res({ error: 'Forbidden' }, 403);
    const g = await accessToken(cfg.account);
    const objectId = walletIds(cfg.issuer, { id: input.card_id, provider_id: input.card_id }).objectId;
    const o = await patch(g, `loyaltyObject/${encodeURIComponent(objectId)}`, { state: 'EXPIRED', accountName: '—', accountId: ERASED });
    return res({ expired: o.ok, reason: o.status === 404 ? 'not_in_wallet' : undefined });
  } catch (e) {
    console.error('blade-wallet', e instanceof Error ? e.message : e);
    return res({ error: 'Wallet indisponible pour le moment.' }, 502);
  }
});
