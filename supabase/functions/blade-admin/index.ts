import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { allowRequest } from '../_shared/rate-limit.ts';

const providerId = z.uuid().toLowerCase();
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('delete_provider'), provider_id: providerId, confirm_name: z.string().trim().min(1) }),
  z.object({ action: z.literal('purge_files'), provider_id: providerId }),
]);
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const refused = () => reply({ error: 'Réservé au superadmin.' }, 403);

async function purgeBucket(db: SupabaseClient, bucket: string, id: string) {
  const root = providerId.parse(id);
  const storage = db.storage.from(bucket);
  const folders = [root];
  const files: string[] = [];
  // On termine la pagination avant de retirer des objets, sinon les offsets se décalent.
  for (const folder of folders) {
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await storage.list(folder, { limit: 100, offset, sortBy: { column: 'name', order: 'asc' } });
      if (error || !data) return false;
      for (const entry of data) {
        if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\/]/.test(entry.name)) return false;
        const path = `${folder}/${entry.name}`;
        if (entry.id == null) folders.push(path);
        else files.push(path);
      }
      if (data.length < 100) break;
    }
  }
  for (let i = 0; i < files.length; i += 100) {
    const { error } = await storage.remove(files.slice(i, i + 100));
    if (error) return false;
  }
  const check = await storage.list(root, { limit: 1 });
  return !check.error && check.data?.length === 0;
}

async function purge(db: SupabaseClient, id: string) {
  const [log, provider] = await Promise.all([
    db.from('blade_provider_deletions').select('provider_id').eq('provider_id', id).single(),
    db.from('blade_providers').select('id').eq('id', id).maybeSingle(),
  ]);
  if (log.error || !log.data || provider.error || provider.data) return false;
  const results = await Promise.all(['blade-provider-media', 'blade-works'].map(bucket => purgeBucket(db, bucket, id)));
  if (!results.every(Boolean)) return false;
  const update = await db.from('blade_provider_deletions').update({ files_purged_at: new Date().toISOString() })
    .eq('provider_id', id).select('provider_id').single();
  return !update.error && !!update.data;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return reply({ error: 'Méthode refusée.' }, 405);
  try {
    const token = /^Bearer (\S+)$/i.exec(req.headers.get('Authorization') ?? '')?.[1];
    if (!token) return reply({ error: 'Connexion requise.' }, 401);
    if (!await allowRequest(req, 'blade-admin', 20, 60)) return reply({ error: 'Trop de demandes. Réessaie dans une minute.' }, 429);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return reply({ error: 'Demande invalide.' }, 400);
    const input = parsed.data;
    const url = Deno.env.get('SUPABASE_URL')!;
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: { user }, error: authError } = await caller.auth.getUser(token);
    if (authError || !user) return reply({ error: 'Reconnecte-toi.' }, 401);
    if (input.action === 'delete_provider') {
      const { data, error } = await caller.rpc('blade_admin_delete_provider', {
        p_provider: input.provider_id, p_confirm_name: input.confirm_name,
      });
      if (error?.code === '42501') return refused();
      if (error?.code === '22023') {
        return reply({ error: 'Suppression refusée. Vérifie le nom, les dépendances du compte et l’état Stripe en rouvrant l’aperçu.' }, 409);
      }
      if (error?.code === '55P03') return reply({ error: 'Une modification est en cours. Réessaie dans un instant.' }, 409);
      if (error || data?.provider_id !== input.provider_id) {
        return reply({ error: 'Suppression refusée ou non confirmée. Recharge l’aperçu pour vérifier le compte et ses dépendances.' }, 409);
      }
    } else {
      const { data, error } = await caller.rpc('is_superadmin');
      if (error || data !== true) return refused();
    }
    // Après validation SQL, une panne Storage ne doit jamais faire rejouer la suppression.
    let files_purged = false;
    try {
      const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
      files_purged = await purge(admin, input.provider_id);
    } catch { /* Reprise possible sur le journal, sans exposer de chemin ni de détail interne. */ }
    if (!files_purged && input.action === 'purge_files') return reply({ error: 'Effacement des fichiers non confirmé.' }, 409);
    return reply({ ok: true, files_purged });
  } catch {
    return reply({ error: 'Opération non confirmée. Actualise la page avant de réessayer.' }, 500);
  }
});
