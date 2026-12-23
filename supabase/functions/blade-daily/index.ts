// Daily BLADE job (scheduled once a day): reminders for tomorrow's appointments, review requests for yesterday's and
// one-month inactivity alerts. Idempotent: every email is recorded so repeat calls send nothing new.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { mediaEmail } from '../_shared/blade-media-email.ts';
import { sendReservedMedia, BLADE_SITE, detailRows, esc, frDate, layout, sendEmail, sendPlanEmail, superadminEmails } from '../_shared/blade-email.ts';
import { offerChange, planEmail } from '../_shared/blade-plan-email.ts';
import { requestReview, type ReviewBooking } from '../_shared/blade-reviews.ts';

const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const parisDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

// Called only by the pg_cron job blade-daily, which sends x-cron-secret read from Supabase Vault
// (same secret as send-booking-reminders). Without the secret configured, every call is refused.
const CRON_SECRET = Deno.env.get('REMINDERS_CRON_SECRET') ?? '';
const safeEqual = (a: string, b: string) => {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

type PlanNotice = { provider_id: string; email: string; name: string | null; plan: string | null; status: string | null; comp_plan: string | null; comp_until: string | null; effective_plan: string; attempt: number };
async function planNotices(db: SupabaseClient) {
  const { data, error } = await db.rpc('blade_claim_plan_notices', { p_limit: 10 });
  if (error) { console.error('Plan notices claim failed', error.code); return res({ error: 'Service indisponible' }, 503); }
  let sent = 0;
  const lot = (data ?? []) as PlanNotice[];
  for (const [i, n] of lot.entries()) {
    if (i) await new Promise(r => setTimeout(r, 600)); // limite de débit de Resend
    const mail = planEmail({ name: n.name, ...offerChange(n, n.effective_plan) });
    // Le numéro d'essai permet de réessayer après un échec : le quota refuse deux fois la même clé.
    const key = `blade-offer-${n.provider_id}-${n.comp_plan ?? 'none'}-${n.comp_until ?? ''}-${n.attempt}`;
    if (!(await sendPlanEmail(n.email, mail, key))) continue;
    const done = await db.rpc('blade_plan_notice_sent', { p_provider: n.provider_id, p_plan: n.comp_plan, p_until: n.comp_until });
    if (done.error) console.error('Plan notice not recorded', done.error.code);
    sent++;
  }
  return res({ claimed: lot.length, sent });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return res({ error: 'Method not allowed' }, 405);
  if (!CRON_SECRET) { console.error('REMINDERS_CRON_SECRET missing: blade-daily disabled'); return res({ error: 'Service indisponible' }, 503); }
  if (!safeEqual(req.headers.get('x-cron-secret') ?? '', CRON_SECRET)) return res({ error: 'Non autorisé' }, 401);
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return res({ error: 'Service indisponible' }, 503);
  const db = createClient(url, key, { auth: { persistSession: false } });
  // Tâche courte appelée par le cron blade-plan-notices : e-mails de plan offert, sans le reste du travail quotidien.
  const { job } = await req.json().catch(() => ({})) as { job?: unknown };
  if (job === 'plan_notices') return await planNotices(db);
  if (job !== undefined) return res({ error: 'Tâche inconnue' }, 400);
  let reminders = 0, inactivity = 0, reviews = 0;

  // 1. Reminders for tomorrow (Paris time), only for providers with automatic emails on.
  const tomorrow = parisDate(new Date(Date.now() + 24 * 3600 * 1000));
  const { data: providers } = await db.from('blade_providers').select('id,user_id,status,display_name,email,opt_auto_emails,last_active_at,inactivity_notified_at');
  // Automatic reminders are a Pro/Premium feature: skip providers on the free plan.
  const candidates = (providers ?? []).filter(p => p.status === 'active' && p.opt_auto_emails);
  const plans = await Promise.all(candidates.map(async p => {
    const { data, error } = await db.rpc('blade_effective_plan', { p_provider: p.id });
    return error ? 'free' : String(data ?? 'free');
  }));
  const emailing = new Map(candidates.filter((_, i) => plans[i] !== 'free').map(p => [p.id, p]));
  if (emailing.size) {
    const { data: bookings } = await db.from('bookings').select('id,provider_id,client_name,client_email,appointment_date,appointment_time,services(name)')
      .eq('appointment_date', tomorrow).eq('status', 'confirmed').is('blade_reminder_sent_at', null).in('provider_id', [...emailing.keys()]).limit(500);
    for (const b of bookings ?? []) {
      const p = emailing.get(b.provider_id)!;
      const service = (b.services as { name?: string } | null)?.name ?? 'Prestation';
      const ok = await sendEmail([b.client_email], 'BLADE — Rappel : ton rendez-vous est demain',
        layout('Rappel : rendez-vous demain', `<p>Bonjour ${esc(b.client_name)},</p><p>Petit rappel pour ton rendez-vous de demain.</p>${detailRows([['Professionnel', p.display_name ?? 'BLADE'], ['Prestation', service], ['Date', frDate(b.appointment_date)], ['Heure', String(b.appointment_time).slice(0, 5)]])}<p>En cas d'empêchement, préviens ton professionnel au moins 1 heure avant.</p>`,
          { label: 'Mes rendez-vous', url: `${BLADE_SITE}/client/rendez-vous` }), `blade-reminder-${b.id}-${b.appointment_date}-${b.appointment_time}`, p.email ?? undefined);
      if (ok) {
        reminders++;
        await db.from('bookings').update({ blade_reminder_sent_at: new Date().toISOString() })
          .eq('id', b.id).eq('appointment_date', b.appointment_date).eq('appointment_time', b.appointment_time);
      }
    }
  }

  // 2. Review requests for yesterday's appointments (Paris time), once per booking, for providers with automatic emails on.
  const yesterday = parisDate(new Date(Date.now() - 24 * 3600 * 1000));
  // Même périmètre que les rappels : pros Pro et Premium avec emails automatiques.
  const reviewing = emailing;
  if (reviewing.size) {
    const { data: done } = await db.from('bookings').select('id,provider_id,client_id,client_name,client_email,appointment_date,appointment_time,blade_duration_minutes,services(name,duration_minutes)')
      .eq('appointment_date', yesterday).in('status', ['confirmed', 'completed']).in('provider_id', [...reviewing.keys()]).limit(500);
    const ids = (done ?? []).map(b => b.id);
    const { data: asked } = ids.length ? await db.from('blade_reviews').select('booking_id').in('booking_id', ids) : { data: [] };
    const askedSet = new Set((asked ?? []).map(r => r.booking_id));
    for (const b of done ?? []) {
      if (askedSet.has(b.id) || !b.client_email) continue;
      const p = reviewing.get(b.provider_id)!;
      if ((await requestReview(db, b as unknown as ReviewBooking, p.display_name ?? 'Ton professionnel', p.email)) === 'sent') reviews++;
    }
  }

  // 3. Inactivity: active providers with no activity for 30 days, alerted once per inactive period.
  const limit = Date.now() - 30 * 24 * 3600 * 1000;
  const inactive = (providers ?? []).filter(p => p.status === 'active' && new Date(p.last_active_at).getTime() < limit
    && (!p.inactivity_notified_at || new Date(p.inactivity_notified_at).getTime() < new Date(p.last_active_at).getTime()));
  const admins = inactive.length ? await superadminEmails(db) : [];
  for (const p of inactive) {
    const since = new Date(p.last_active_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });
    const name = p.display_name ?? p.email ?? 'Prestataire';
    const toProvider = await sendEmail([p.email ?? ''], 'BLADE — On ne t’a pas vu depuis un mois',
      layout('Ton espace BLADE t’attend', `<p>Bonjour ${esc(name)},</p><p>Tu ne t'es pas connecté à ton espace professionnel depuis le ${esc(since)}.</p><p>Pense à mettre à jour tes disponibilités et tes prestations pour que tes clients puissent continuer à réserver.</p>`,
        { label: 'Ouvrir mon espace', url: `${BLADE_SITE}/pro` }), `blade-inactive-provider-${p.id}-${p.last_active_at}`);
    const toAdmin = await sendEmail(admins, `BLADE — Prestataire inactif depuis un mois : ${name}`,
      layout('Prestataire inactif', `<p><strong>${esc(name)}</strong> (${esc(p.email)}) n'est plus actif depuis le ${esc(since)}.</p><p>Un email de relance lui a ${toProvider ? 'été envoyé' : "<strong>pas</strong> pu être envoyé"}.</p>`,
        { label: 'Ouvrir le superadmin', url: `${BLADE_SITE}/pro/superadmin` }), `blade-inactive-admin-${p.id}-${p.last_active_at}`);
    if (toProvider || toAdmin) { inactivity++; await db.from('blade_providers').update({ inactivity_notified_at: new Date().toISOString() }).eq('id', p.id); }
  }
  // Les rappels passent en premier. La RPC réserve atomiquement au plus 40 résumés.
  let digests = 0, failed = 0;
  if (Deno.env.get('RESEND_API_KEY')) {
    const { data, error } = await db.rpc('blade_claim_media_digests');
    if (error) failed++;
    for (const digest of (data ?? []).slice(0, 40)) {
      if (await sendReservedMedia(digest.email, mediaEmail(BLADE_SITE, digest))) digests++;
      else failed++;
    }
  }
  console.info({ digests, failed });
  return res({ reminders, reviews, inactivity, digests, failed });
});
