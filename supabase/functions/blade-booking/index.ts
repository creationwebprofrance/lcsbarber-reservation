// BLADE client booking: slot list, price quote and booking creation for a signed-in client.
// Every price, slot and status is recomputed here; the browser only sends choices.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { BLADE_SITE, detailRows, esc, frDate, layout, sendEmail } from '../_shared/blade-email.ts';
import { allowRequest } from '../_shared/rate-limit.ts';
import { parisInstant, type BusyInterval } from '../_shared/blade-booking-rules.ts';
import { DEFAULT_PRICING, DOMICILE_ADDRESS, DOMICILE_OFFERS, PHONE_OK, allowedModes, bookableSlots, checkAnswers, depositFor, initialStatus, modeLabel, quote, serviceDuration, slotsForDate, type BookingModes, type Mode, type Override, type Pricing, type Question, type Rule } from '../_shared/blade-booking-rules.ts';

// Public Mapbox token already shipped to browsers (domain-restricted).
const MAPBOX = 'pk.eyJ1IjoibGNoaXBhbiIsImEiOiJjbWZtOHc1dG4wZDdzMmlzN3hmeDRldnhzIn0.lK1A8wh63mIkudWk8h7f6Q';
// Point de départ des trajets de LCS Barber : le salon (Imp. des Hirondelles, 95380 Puiseux-en-France).
const LCS_ORIGIN: [number, number] = [2.493276, 49.054706];

const Iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Time = z.string().regex(/^\d{2}:\d{2}$/);
const ModeS = z.enum(['domicile', 'deplacement']);
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('days'), provider_id: z.uuid(), service_id: z.uuid().optional(), mode: ModeS }),
  z.object({ action: z.literal('slots'), service_id: z.uuid().optional(), provider_id: z.uuid().optional(), mode: ModeS, date: Iso }),
  z.object({ action: z.literal('quote'), service_id: z.uuid(), mode: ModeS, date: Iso, time: Time, address: z.string().max(300).optional() }),
  z.object({ action: z.literal('create'), service_id: z.uuid(), mode: ModeS, date: Iso, time: Time, address: z.string().max(300).optional(),
    name: z.string().trim().min(2).max(100), phone: z.string().trim().max(25), notes: z.string().trim().max(500).optional(),
    answers: z.record(z.string().max(40), z.string().max(300)).optional(), rules_ack: z.boolean().optional() }),
]);
const FREE_MONTHLY_BOOKINGS = 20;
async function effectivePlan(db: SupabaseClient, providerId: string): Promise<string> {
  const { data, error } = await db.rpc('blade_effective_plan', { p_provider: providerId });
  if (error) throw error;
  return typeof data === 'string' ? data : 'free';
}
const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

function parisNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(p => [p.type, p.value]));
  return { today: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
function addDays(iso: string, n: number) { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

async function geocode(query: string): Promise<[number, number] | null> {
  try {
    const g = await fetch(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${MAPBOX}&country=FR&limit=1`).then(r => r.json());
    const c = g?.features?.[0]?.center; const lng = Number(c?.[0]), lat = Number(c?.[1]);
    return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
  } catch { return null; }
}
// Point de départ géocodé gardé en mémoire du worker (1 h) : évite de refaire l'appel à chaque devis.
const originCache = new Map<string, { at: number; origin: [number, number] | null }>();

async function travelMinutes(origin: [number, number], address: string): Promise<number | null> {
  try {
    const c = await geocode(address); if (!c) return null;
    const d = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving/${origin[0]},${origin[1]};${c[0]},${c[1]}?access_token=${MAPBOX}`).then(r => r.json());
    const s = d?.routes?.[0]?.duration; return typeof s === 'number' ? Math.ceil(s / 60) : null;
  } catch { return null; }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return res({ error: 'Method not allowed' }, 405);
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return res({ error: 'Service indisponible' }, 503);
  const db = createClient(url, key, { auth: { persistSession: false } });
  const token = req.headers.get('Authorization')?.replace(/^Bearer /, '');
  if (!token) return res({ error: 'Connecte-toi pour réserver' }, 401);
  const { data: { user } } = await db.auth.getUser(token);
  if (!user?.email) return res({ error: 'Connecte-toi pour réserver' }, 401);
  if (!(await allowRequest(req, 'blade-booking-read', 120, 600))) return res({ error: 'Trop de requêtes. Réessaie plus tard.' }, 429);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return res({ error: 'Informations invalides' }, 400);
  const input = parsed.data;
  const mode = input.mode as Mode;

  try {
    let service: { id: string; name: string; price: number; duration_minutes: number; duration_domicile_minutes: number | null; is_active: boolean; provider_id: string | null } | null = null;
    if (input.service_id) {
      const { data } = await db.from('services').select('id,name,price,duration_minutes,duration_domicile_minutes,is_active,provider_id').eq('id', input.service_id).maybeSingle();
      if (!data?.is_active || !data.provider_id) return res({ error: 'Prestation indisponible' }, 404);
      service = data;
    }
    const providerId = service?.provider_id ?? (input.action === 'slots' || input.action === 'days' ? input.provider_id : undefined);
    if (!providerId || ('provider_id' in input && input.provider_id && service && input.provider_id !== service.provider_id)) return res({ error: 'Professionnel introuvable' }, 404);
    const { data: provider } = await db.from('blade_providers').select('id,user_id,status,opt_searchable,display_name,email,opt_auto_emails,opt_payment_links,revolut_url,stripe_link_url').eq('id', providerId).maybeSingle();
    if (!provider || provider.status !== 'active' || !provider.opt_searchable) return res({ error: 'Ce professionnel ne prend pas de rendez-vous pour le moment' }, 409);
    // Un profil incomplet ne peut proposer que des prestations actives à prix positif.
    // Les profils complets conservent leurs éventuelles prestations gratuites.
    if (service && !(service.price > 0)) {
      const { data: checklist, error } = await db.rpc('blade_profile_checklist', { p_provider: provider.id });
      if (error || checklist?.complete !== true) return res({ error: 'Prestation indisponible' }, 404);
    }
    // Provider booking page settings: offered places, questions, conditions, "sur place" address.
    const { data: page } = await db.from('blade_provider_pages').select('*').eq('provider_id', provider.id).maybeSingle();
    if (!allowedModes(page?.booking_modes as BookingModes | undefined).includes(mode)) return res({ error: 'Ce lieu n’est pas proposé par ce professionnel' }, 400);
    const proName = provider.display_name ?? 'Le professionnel';
    // LCS Barber (superadmin) keeps its historic calendar (calendar_settings + date_overrides, no provider column);
    // every other provider uses its own hours (blade_provider_hours + blade_provider_date_overrides).
    const { data: superadmins } = await db.from('user_roles').select('user_id').eq('role', 'superadmin');
    const hasCalendar = (superadmins ?? []).some(r => r.user_id === provider.user_id);
    const { today, minutes } = parisNow();
    const loadHours = async (from: string, to: string): Promise<{ rules: Rule[]; overrides: Override[] }> => {
      const [{ data: rules, error: e1 }, { data: overrides, error: e2 }] = await Promise.all(hasCalendar ? [
        db.from('calendar_settings').select('day_of_week,start_time,end_time,is_available,mode'),
        db.from('date_overrides').select('date,start_time,end_time,is_available,mode').gte('date', from).lte('date', to),
      ] : [
        db.from('blade_provider_hours').select('day_of_week,start_time,end_time,mode').eq('provider_id', provider.id),
        db.from('blade_provider_date_overrides').select('date,start_time,end_time,is_available,mode').eq('provider_id', provider.id).gte('date', from).lte('date', to),
      ]);
      // Hours tables missing (migration not applied or rolled back): no slot rather than a server error.
      const missing = (e: { code?: string } | null) => e?.code === '42P01' || e?.code === 'PGRST205';
      if (!hasCalendar && (missing(e1) || missing(e2))) return { rules: [], overrides: [] };
      if (e1 || e2) throw e1 ?? e2;
      const hhmm = (t: unknown) => t == null ? null : String(t).slice(0, 5);
      return {
        rules: (rules ?? []).map(r => ({ ...r, start_time: hhmm(r.start_time)!, end_time: hhmm(r.end_time)!, is_available: r.is_available ?? true })) as Rule[],
        overrides: (overrides ?? []).map(o => ({ ...o, start_time: hhmm(o.start_time), end_time: hhmm(o.end_time) })) as Override[],
      };
    };
    // Dans le parcours « date d’abord », au moins une prestation proposée doit tenir.
    let durations: number[];
    if (service) durations = [serviceDuration(service, mode)];
    else {
      const { data: offers, error } = await db.from('services').select('name,duration_minutes,duration_domicile_minutes')
        .eq('provider_id', provider.id).eq('is_active', true);
      if (error) throw error;
      durations = [...new Set(offers.filter(s => !hasCalendar || mode !== 'domicile' || DOMICILE_OFFERS[s.name])
        .map(s => serviceDuration(s, mode)))].sort((a, b) => a - b);
      if (!durations.length) return res(input.action === 'days' ? { days: [] } : { slots: [] });
    }
    const duration = durations[0];
    const loadBlocks = async (from: string, to: string): Promise<BusyInterval[]> => {
      const until = parisInstant(addDays(to, 1), '00:00').getTime() + durations[durations.length - 1] * 60000;
      const { data, error, count } = await db.from('blade_provider_unavailability')
        .select('starts_at,ends_at', { count: 'exact' }).eq('provider_id', provider.id)
        .gt('ends_at', parisInstant(from, '00:00').toISOString()).lt('starts_at', new Date(until).toISOString());
      if (error || !data || count !== data.length) throw new Error('Disponibilités incomplètes');
      return data;
    };
    if (input.action === 'days') {
      const last = addDays(today, 92);
      const [{ rules, overrides }, blocks] = await Promise.all([loadHours(today, last), loadBlocks(today, last)]);
      const days: string[] = [];
      for (let d = today; d <= last; d = addDays(d, 1)) {
        if (bookableSlots(slotsForDate(rules, overrides, mode, d), [], d, today, minutes, blocks, duration).length) days.push(d);
      }
      return res({ days });
    }

    if (input.date < today || input.date > addDays(today, 92)) return res({ error: 'Date hors des disponibilités' }, 400);
    const [{ rules, overrides }, { data: taken, error: takenError }, blocks] = await Promise.all([
      loadHours(input.date, input.date),
      db.from('bookings').select('appointment_time,client_email').eq('provider_id', provider.id).eq('appointment_date', input.date).in('status', ['pending', 'confirmed']),
      loadBlocks(input.date, input.date),
    ]);
    if (takenError) throw takenError;
    const open = slotsForDate(rules, overrides, mode, input.date);
    const takenByOthers = (taken ?? []).filter(b => String(b.client_email).toLowerCase() !== user.email!.toLowerCase()).map(b => String(b.appointment_time));
    const slots = bookableSlots(open, takenByOthers, input.date, today, minutes, blocks, duration);
    if (input.action === 'slots') {
      if (service) return res({ slots });
      const maxDuration: Record<string, number> = {};
      for (const length of durations) {
        for (const t of bookableSlots(slots, [], input.date, today, minutes, blocks, length)) maxDuration[t] = length;
      }
      return res({ slots, maxDuration });
    }
    if (!service) return res({ error: 'Choisis une prestation' }, 400);

    if (!slots.includes(input.time)) return res({ error: 'Ce créneau n’est plus disponible. Choisis-en un autre.' }, 409);
    const { data: priceRows } = await db.from('pricing_settings').select('setting_key,setting_value').eq('provider_id', provider.id);
    const pricing: Pricing = { ...DEFAULT_PRICING };
    for (const r of priceRows ?? []) if (r.setting_key in pricing) (pricing as Record<string, number>)[r.setting_key] = Number(r.setting_value);

    const address = mode === 'domicile' ? (page?.salon_address?.trim() || (hasCalendar ? DOMICILE_ADDRESS : 'Chez le professionnel')) : (input.address ?? '').trim();
    let minutesAway = 0;
    if (mode === 'deplacement') {
      if (address.length < 8) return res({ error: 'Indique ton adresse complète' }, 400);
      // Départ : le salon de LCS Barber, sinon la position du professionnel (salon géolocalisé,
      // adresse « sur place », puis ville de sa page). Sans aucun point connu, pas de frais de trajet.
      let origin: [number, number] | null = hasCalendar ? LCS_ORIGIN : null;
      const cached = originCache.get(provider.id);
      if (!origin && cached && Date.now() - cached.at < 3600e3) origin = cached.origin;
      else if (!origin) {
        const { data: salon } = await db.from('blade_salons').select('lat,lng').eq('provider_id', provider.id).maybeSingle();
        if (salon?.lat != null && salon?.lng != null) origin = [Number(salon.lng), Number(salon.lat)];
      }
      // Adresse masquée : on part de la ville pour ne pas la trahir via les temps de trajet.
      if (!origin && page?.salon_address && page.salon_address_visible !== false) origin = await geocode(page.salon_address);
      if (!origin && page?.city) origin = await geocode(page.city);
      if (!hasCalendar && !(cached && Date.now() - cached.at < 3600e3)) originCache.set(provider.id, { at: Date.now(), origin });
      if (origin) {
        const m = await travelMinutes(origin, address);
        if (m === null) return res({ error: 'Adresse introuvable. Vérifie-la (numéro, rue, ville).' }, 400);
        minutesAway = m;
      } else {
        if (!(await geocode(address))) return res({ error: 'Adresse introuvable. Vérifie-la (numéro, rue, ville).' }, 400);
        console.warn('blade-booking: aucun point de départ pour le professionnel', provider.id);
      }
    }
    const q = quote(service, mode, input.date, input.time, today, pricing, minutesAway, hasCalendar ? DOMICILE_OFFERS : null);
    if (!q) return res({ error: 'Cette prestation n’est pas proposée pour ce lieu' }, 400);
    // Plan rules: the Découverte (free) plan never offers online deposit links.
    const plan = await effectivePlan(db, provider.id);
    const status = initialStatus(plan === 'free' ? { ...provider, opt_payment_links: false } : provider);
    const deposit = status === 'pending' ? depositFor(q.total) : 0;
    if (input.action === 'quote') return res({ quote: q, status, deposit, travel_minutes: minutesAway });

    if (plan === 'free') {
      const { data: used, error: countError } = await db.rpc('blade_month_booking_count', { p_provider: provider.id, p_day: input.date });
      if (countError) throw countError;
      if (Number(used ?? 0) >= FREE_MONTHLY_BOOKINGS) return res({ error: 'Ce professionnel a atteint sa limite de réservations en ligne pour ce mois. Contacte-le directement pour prendre rendez-vous.', code: 'plan_limit' }, 409);
    }
    if (!PHONE_OK(input.phone)) return res({ error: 'Numéro de téléphone invalide' }, 400);
    if (page?.booking_rules && input.rules_ack !== true) return res({ error: 'Accepte les conditions du professionnel pour réserver' }, 400);
    const checked = checkAnswers((page?.custom_questions ?? []) as Question[], input.answers);
    if (checked.error) return res({ error: checked.error }, 400);
    const answers = checked.rows ?? [];
    const since = (ms: number) => new Date(Date.now() - ms).toISOString();
    const [{ count: hour }, { count: day }] = await Promise.all([
      db.from('bookings').select('id', { count: 'exact', head: true }).ilike('client_email', user.email).gte('created_at', since(3600e3)),
      db.from('bookings').select('id', { count: 'exact', head: true }).ilike('client_email', user.email).gte('created_at', since(86400e3)),
    ]);
    if ((hour ?? 0) >= 3 || (day ?? 0) >= 5) return res({ error: 'Trop de réservations récentes. Réessaie plus tard.' }, 429);

    const notes = [`Réservé via BLADE · ${modeLabel(mode, proName)}`, deposit ? `Acompte attendu : ${deposit} €` : null, ...answers.map(a => `${a.label} : ${a.answer}`), input.notes || null].filter(Boolean).join('\n');
    // Le calcul du trajet peut avoir pris plusieurs secondes.
    const fresh = parisNow();
    if (!bookableSlots([input.time], [], input.date, fresh.today, fresh.minutes, await loadBlocks(input.date, input.date), duration).length) {
      return res({ error: 'Ce créneau n’est plus disponible. Choisis-en un autre.' }, 409);
    }
    const { data: booking, error } = await db.from('bookings').insert({
      blade_duration_minutes: duration, service_id: service.id, provider_id: provider.id, client_name: input.name, client_email: user.email, client_phone: input.phone,
      client_address: address, appointment_date: input.date, appointment_time: input.time, status, total_price: q.total,
      travel_fee: q.travel, deposit_paid: false, notes, answers: answers.length ? answers : null,
    }).select('id,status').single();
    if (error || !booking) { console.error('insert', error?.code); return res({ error: 'La réservation n’a pas pu être enregistrée' }, 500); }

    const { data: existing } = await db.from('clients').select('id').ilike('email', user.email).limit(1);
    if (!existing?.length) await db.from('clients').insert({ email: user.email, name: input.name, phone: input.phone, address: mode === 'deplacement' ? address : null, provider_id: provider.id });

    let emailSent = false;
    if (provider.opt_auto_emails) {
      const rows = detailRows([['Professionnel', proName], ['Prestation', q.label], ['Lieu', `${modeLabel(mode, proName)} — ${address}`], ['Date', frDate(input.date)], ['Heure', input.time], ['Total', `${q.total} €`], ...(deposit ? [['Acompte', `${deposit} €`] as [string, string]] : [])]);
      const clientHtml = status === 'confirmed'
        ? layout('Rendez-vous confirmé', `<p>Bonjour ${esc(input.name)},</p><p>Ton rendez-vous avec ${esc(proName)} est confirmé.</p>${rows}`, { label: 'Mes rendez-vous', url: `${BLADE_SITE}/client/rendez-vous` })
        : layout('Réservation enregistrée — acompte à régler', `<p>Bonjour ${esc(input.name)},</p><p>Ta réservation est enregistrée. Elle sera confirmée dès que ${esc(proName)} aura reçu ton acompte de <strong>${deposit} €</strong>.</p>${rows}`, { label: 'Payer l’acompte', url: `${BLADE_SITE}/client/rendez-vous` });
      const a = await sendEmail([user.email], status === 'confirmed' ? 'BLADE — Rendez-vous confirmé' : 'BLADE — Acompte à régler pour ton rendez-vous', clientHtml, `blade-book-client-${booking.id}`);
      const b = await sendEmail([provider.email ?? ''], `BLADE — Nouveau rendez-vous : ${input.name}`,
        layout('Nouveau rendez-vous', `<p><strong>${esc(input.name)}</strong> (${esc(user.email)} · ${esc(input.phone)}) a réservé.</p>${rows}${answers.length ? detailRows(answers.map(a => [a.label, a.answer] as [string, string])) : ''}<p>${status === 'pending' ? 'Le rendez-vous reste en attente jusqu’à ce que tu confirmes la réception de l’acompte.' : 'Le rendez-vous est confirmé.'}</p>`, { label: 'Ouvrir mon agenda', url: `${BLADE_SITE}/pro/${status === 'pending' ? 'paiements' : 'agenda'}` }), `blade-book-provider-${booking.id}`);
      emailSent = a || b;
    }
    return res({ booking_id: booking.id, status: booking.status, total: q.total, deposit, email_sent: emailSent });
  } catch {
    console.error('Échec de blade-booking');
    return res({ error: 'Erreur serveur' }, 500);
  }
});
