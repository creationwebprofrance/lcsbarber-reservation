// BLADE slot request: stored server-side, then emailed to LCS Barber when its automatic emails are on.
import { serve } from 'https://deno.land/std@0.190.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { BLADE_SITE, detailRows, esc, frDate, layout, sendEmail } from '../_shared/blade-email.ts';
import { LCS_PROVIDER_USER } from '../_shared/slot-requests.ts';
import { allowRequest } from '../_shared/rate-limit.ts';
import { requestDays, type BusyCalendar } from '../_shared/blade-booking-rules.ts';

const schema = z.object({
  request_id: z.string().uuid(), client_name: z.string().trim().min(2).max(100),
  client_email: z.string().trim().email().max(255), mode: z.enum(['domicile','deplacement']),
  requested_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { const d = new Date(`${v}T12:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0,10) === v; }),
  requested_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), message: z.string().trim().max(1000).default(''),
});
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return reply({ error: 'Méthode non autorisée.' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL'); const anon = Deno.env.get('SUPABASE_ANON_KEY'); const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !anon || !key) return reply({ error: 'Service indisponible.' }, 503);
    const auth = req.headers.get('Authorization');
    if (!auth?.startsWith('Bearer ')) return reply({ error: 'Connecte-toi pour envoyer une demande.' }, 401);
    const client = createClient(url, anon, { auth: { persistSession: false } });
    const { data: { user }, error: authError } = await client.auth.getUser(auth.slice(7));
    if (authError || !user || !user.email) return reply({ error: 'Connexion expirée. Reconnecte-toi.' }, 401);
    if (!user.email_confirmed_at) return reply({ error: 'Vérifie ton adresse e-mail avant d’envoyer une demande.' }, 403);
    let body: unknown; try { body = await req.json(); } catch { return reply({ error: 'Demande invalide.' }, 400); }
    const parsed = schema.safeParse(body);
    if (!parsed.success) return reply({ error: 'Vérifie ton nom, ton e-mail, la date et l’horaire.' }, 400);
    const input = parsed.data;
    if (input.client_email.toLowerCase() !== user.email.toLowerCase()) return reply({ error: 'Utilise l’e-mail de ton compte.' }, 400);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
    if (input.requested_date < today) return reply({ error: 'Choisis une date à partir d’aujourd’hui.' }, 400);
    if (!(await allowRequest(req, 'blade-slot-request-read', 120, 600))) return reply({ error: 'Trop de demandes. Réessaie plus tard.' }, 429);
    const db = createClient(url, key, { auth: { persistSession: false } });
    const { data: provider, error: providerError } = await db.from('blade_providers').select('id,email,status,opt_auto_emails').eq('user_id', LCS_PROVIDER_USER).single();
    if (providerError || provider?.status !== 'active') return reply({ error: 'Professionnel indisponible.' }, 503);
    const { data: calendar, error: calendarError } = await db.rpc('blade_public_busy', {
      p_provider: provider.id, p_from: input.requested_date, p_to: input.requested_date,
    });
    if (calendarError || !calendar) return reply({ error: 'Impossible de vérifier les disponibilités.' }, 503);
    const [day] = requestDays(calendar as BusyCalendar, input.mode, new Date());
    if (!day?.slots.some(s => s.time === input.requested_time && !s.disabled)) {
      return reply({ error: 'Ce créneau est indisponible. Choisis un autre horaire.' }, 409);
    }
    const { data: id, error } = await db.rpc('create_blade_slot_request', { p_id:input.request_id, p_user_id:user.id, p_name:input.client_name, p_email:user.email, p_mode:input.mode, p_date:input.requested_date, p_time:input.requested_time, p_message:input.message });
    if (error || !id) {
      const limited = error?.message.includes('Too many requests');
      return reply({ error: limited ? 'Trop de demandes. Réessaie dans une heure.' : 'La demande n’a pas été enregistrée.' }, limited ? 429 : 400);
    }
    const { data: stored, error: readError } = await db.from('slot_requests').select('client_name,client_email,mode,requested_date,requested_time,message,email_sent_at').eq('id', id).single();
    if (readError || !stored) return reply({ id, email_sent:false });
    if (stored.email_sent_at) return reply({ id, email_sent:true });
    if (!provider.email || !provider.opt_auto_emails) return reply({ id, email_sent:false });
    const html = layout('Nouvelle demande de créneau', `<p><strong>${esc(stored.client_name)}</strong> demande un créneau.</p>${detailRows([['Email', stored.client_email], ['Date souhaitée', frDate(stored.requested_date)], ['Heure', stored.requested_time.slice(0,5)], ['Lieu', stored.mode === 'deplacement' ? 'Chez le client' : 'Chez toi']])}${stored.message ? `<p>${esc(stored.message)}</p>` : ''}<p>Cette demande n'est pas une réservation confirmée.</p>`, { label: 'Voir mes demandes', url: `${BLADE_SITE}/pro/agenda` });
    const sent = await sendEmail([provider.email], `BLADE — Nouvelle demande de créneau : ${stored.client_name}`, html, `blade-slot-request-${id}`, stored.client_email);
    const emailError = 'Notification non envoyée';
    await db.from('slot_requests').update(sent ? { email_sent_at:new Date().toISOString(), email_error:null } : { email_error:emailError }).eq('id', id);
    return reply({ id, email_sent:sent });
  } catch { return reply({ error:'Service indisponible. Réessaie.' }, 500); }
});
