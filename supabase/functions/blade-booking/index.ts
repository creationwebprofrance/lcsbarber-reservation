// BLADE client booking: slot list, price quote and booking creation for a signed-in client.
// Every price, slot and status is recomputed here; the browser only sends choices.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { BLADE_SITE, detailRows, esc, frDate, layout, sendEmail } from '../_shared/blade-email.ts';
import { allowRequest } from '../_shared/rate-limit.ts';
import { bookingMonths, bookingTotals, cartConflict, CART_CONFLICT, type Quote, parisInstant, type BusyInterval } from '../_shared/blade-booking-rules.ts';
import { DEFAULT_PRICING, DOMICILE_ADDRESS, DOMICILE_OFFERS, PHONE_OK, allowedModes, bookableSlots, checkAnswers, depositFor, initialStatus, modeLabel, quote, serviceDuration, slotsForDate, type BookingModes, type Mode, type Override, type Pricing, type Question, type Rule } from '../_shared/blade-booking-rules.ts';

// Public Mapbox token already shipped to browsers (domain-restricted).
const MAPBOX = 'pk.eyJ1IjoibGNoaXBhbiIsImEiOiJjbWZtOHc1dG4wZDdzMmlzN3hmeDRldnhzIn0.lK1A8wh63mIkudWk8h7f6Q';
// Point de départ des trajets de LCS Barber : le salon (Imp. des Hirondelles, 95380 Puiseux-en-France).
const LCS_ORIGIN: [number, number] = [2.493276, 49.054706];

const Iso = z.iso.date();
const Time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const ModeS = z.enum(['domicile', 'deplacement']);
const choice = {
  service_id: z.uuid().toLowerCase(), mode: ModeS, date: Iso, time: Time, address: z.string().max(300).optional(),
};
const itemFields = { ...choice, person: z.string().regex(/^[^\p{Cc}\u2028\u2029]*$/u).trim().max(60).optional() };
const customer = {
  name: z.string().trim().min(2).max(100), phone: z.string().trim().max(25), notes: z.string().trim().max(500).optional(),
  answers: z.record(z.string().max(40), z.string().max(300)).optional(), rules_ack: z.boolean().optional(),
};
const Item = z.strictObject(itemFields);
type Item = z.infer<typeof Item>;
type Service = { id: string; name: string; price: number; price_label: string | null; duration_minutes: number; duration_domicile_minutes: number | null; is_active: boolean; provider_id: string };
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('days'), provider_id: z.uuid(), service_id: z.uuid().optional(), mode: ModeS }),
  z.object({ action: z.literal('slots'), service_id: z.uuid().optional(), provider_id: z.uuid().optional(), mode: ModeS, date: Iso }),
  z.object({ action: z.literal('quote'), ...choice }),
  z.object({ action: z.literal('create'), ...itemFields, ...customer }),
  z.strictObject({ action: z.literal('create_many'), items: z.array(Item).min(2).max(5), ...customer }),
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

async function travelMinutes(origin: [number, number], c: [number, number]): Promise<number | null> {
  try {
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
  if (!parsed.success) {
    const path = parsed.error.issues.find(i => i.path[0] === 'items' && typeof i.path[1] === 'number')?.path;
    return res({ error: 'Informations invalides', index: path?.[1] }, 400);
  }
  const input = parsed.data;
  const items: Item[] = input.action === 'create_many' ? input.items :
    input.action === 'create' || input.action === 'quote' ? [input] : [];
  const first = input.action === 'create_many' ? items[0] : input;
  const mode = first.mode;
  const fail = (index: number, error: string, status = 400, code?: string) =>
    res({ error, code, index: input.action === 'create_many' ? index : undefined }, status);
  const email = user.email;

  try {
    const ids = items.length ? items.map(i => i.service_id) : first.service_id ? [first.service_id.toLowerCase()] : [];
    const services = new Map<string, Service>();
    if (ids.length) {
      const { data, error } = await db.from('services').select('id,name,price,price_label,duration_minutes,duration_domicile_minutes,is_active,provider_id').in('id', [...new Set(ids)]);
      if (error) throw error;
      for (const row of data ?? []) if (row.is_active && row.provider_id) services.set(row.id, row);
      const missing = ids.findIndex(id => !services.has(id));
      if (missing >= 0) return fail(missing, 'Prestation indisponible', 404);
    }
    const service = services.get(ids[0]);
    const providerId = service?.provider_id ?? ('provider_id' in input ? input.provider_id : undefined);
    if (!providerId || ('provider_id' in input && input.provider_id && service && input.provider_id !== providerId)) return fail(0, 'Professionnel introuvable', 404);
    const mixed = ids.findIndex(id => services.get(id)!.provider_id !== providerId);
    if (mixed >= 0) return fail(mixed, 'Choisis le même professionnel pour tous tes rendez-vous.');
    const { data: provider } = await db.from('blade_providers').select('id,user_id,status,opt_searchable,display_name,email,opt_auto_emails,opt_payment_links,revolut_url,stripe_link_url').eq('id', providerId).maybeSingle();
    if (!provider || provider.status !== 'active' || !provider.opt_searchable) return res({ error: 'Ce professionnel ne prend pas de rendez-vous pour le moment' }, 409);
    // Un profil incomplet ne peut proposer que des prestations actives à prix positif.
    // Les profils complets conservent leurs éventuelles prestations gratuites.
    const freeService = ids.findIndex(id => !(services.get(id)!.price > 0));
    if (freeService >= 0) {
      const { data: checklist, error } = await db.rpc('blade_profile_checklist', { p_provider: provider.id });
      if (error || checklist?.complete !== true) return fail(freeService, 'Prestation indisponible', 404);
    }
    // Provider booking page settings: offered places, questions, conditions, "sur place" address.
    const { data: page, error: pageError } = await db.from('blade_provider_pages').select('*').eq('provider_id', provider.id).maybeSingle();
    if (pageError) throw pageError;
    const modes = allowedModes(page?.booking_modes as BookingModes | undefined);
    const invalidMode = (items.length ? items : [first]).findIndex(i => !modes.includes(i.mode));
    if (invalidMode >= 0) return fail(invalidMode, 'Ce lieu n’est pas proposé par ce professionnel');
    const proName = provider.display_name ?? 'Le professionnel';
    // LCS Barber (superadmin) keeps its historic calendar (calendar_settings + date_overrides, no provider column);
    // every other provider uses its own hours (blade_provider_hours + blade_provider_date_overrides).
    const { data: superadmins, error: rolesError } = await db.from('user_roles').select('user_id').eq('role', 'superadmin');
    if (rolesError) throw rolesError;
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
        rules: (rules ?? []).map(r => ({ ...r, start_time: hhmm(r.start_time)!, end_time: hhmm(r.end_time)!, is_available: 'is_available' in r ? r.is_available ?? true : true })) as Rule[],
        overrides: (overrides ?? []).map(o => ({ ...o, start_time: hhmm(o.start_time), end_time: hhmm(o.end_time) })) as Override[],
      };
    };
    // Dans le parcours « date d’abord », au moins une prestation proposée doit tenir.
    let durations: number[];
    if (service) durations = ids.map((id, i) => serviceDuration(services.get(id)!, items[i]?.mode ?? mode));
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
      const until = parisInstant(addDays(to, 1), '00:00').getTime() + Math.max(...durations) * 60000;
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

    const loadAvailability = async (date: string) => {
      const [hours, { data: taken, error, count }, blocks] = await Promise.all([
        loadHours(date, date),
        db.from('bookings').select('appointment_time,client_email', { count: 'exact' }).eq('provider_id', provider.id)
          .eq('appointment_date', date).in('status', ['pending', 'confirmed']),
        loadBlocks(date, date),
      ]);
      if (error || !taken || count !== taken.length) throw new Error('Horaires incomplets');
      const others = taken.filter(b => String(b.client_email).toLowerCase() !== email.toLowerCase()).map(b => String(b.appointment_time));
      return { ...hours, others, blocks };
    };
    const available = ({ rules, overrides, others, blocks }: Awaited<ReturnType<typeof loadAvailability>>, date: string, place: Mode, length: number) => {
      const now = parisNow();
      return bookableSlots(slotsForDate(rules, overrides, place, date), others, date, now.today, now.minutes, blocks, length);
    };
    const outside = (date: string) => date < today || date > addDays(today, 92);
    if (input.action === 'slots') {
      if (outside(input.date)) return fail(0, 'Date hors des disponibilités');
      const calendar = await loadAvailability(input.date);
      const slots = available(calendar, input.date, mode, duration);
      if (service) return res({ slots });
      const maxDuration: Record<string, number> = {};
      for (const length of durations) {
        for (const t of available(calendar, input.date, mode, length)) maxDuration[t] = length;
      }
      return res({ slots, maxDuration });
    }

    const slots = items.map(({ date, time }, index) => ({ date, time, duration: durations[index] }));
    for (const [index, slot] of slots.entries()) {
      if (outside(slot.date)) return fail(index, 'Date hors des disponibilités');
      if (cartConflict(slots.slice(0, index), slot)) return fail(index, CART_CONFLICT, 409);
      if (items[index].mode === 'deplacement' && (items[index].address?.trim().length ?? 0) < 8) return fail(index, 'Indique ton adresse complète');
    }
    const checkSlots = async () => {
      const dates = [...new Set(items.map(i => i.date))];
      const calendars = await Promise.all(dates.map(loadAvailability));
      const index = items.findIndex((i, n) => !available(calendars[dates.indexOf(i.date)], i.date, i.mode, durations[n]).includes(i.time));
      return index < 0 ? null : fail(index, 'Ce créneau n’est plus disponible. Choisis-en un autre.', 409);
    };
    const unavailable = await checkSlots();
    if (unavailable) return unavailable;
    const { data: priceRows, error: priceError } = await db.from('pricing_settings').select('setting_key,setting_value').eq('provider_id', provider.id);
    if (priceError) throw priceError;
    const pricing: Pricing = { ...DEFAULT_PRICING };
    for (const r of priceRows ?? []) if (Object.hasOwn(pricing, r.setting_key)) (pricing as Record<string, number>)[r.setting_key] = Number(r.setting_value);

    const plan = await effectivePlan(db, provider.id);
    const status = initialStatus(plan === 'free' ? { ...provider, opt_payment_links: false } : provider);
    const trips = new Map<string, number>();
    const locations = new Map<string, [number, number] | null>();
    const addressKey = (address: string) => address.trim().toLowerCase().replace(/\s+/g, ' ');
    const locate = async (address: string) => {
      const key = addressKey(address);
      if (!locations.has(key)) locations.set(key, await geocode(address));
      return locations.get(key);
    };
    let origin: [number, number] | null = hasCalendar ? LCS_ORIGIN : null;
    if (items.some(i => i.mode === 'deplacement') && !origin) {
      const cached = originCache.get(provider.id);
      if (cached && Date.now() - cached.at < 3600e3 && cached.origin) origin = cached.origin;
      else {
        const { data: salon, error } = await db.from('blade_salons').select('lat,lng').eq('provider_id', provider.id).maybeSingle();
        if (error) throw error;
        if (salon?.lat != null && salon?.lng != null) origin = [Number(salon.lng), Number(salon.lat)];
        if (!origin && page?.salon_address && page.salon_address_visible !== false) origin = await locate(page.salon_address) ?? null;
        if (!origin && page?.city) origin = await locate(page.city) ?? null;
        originCache.set(provider.id, { at: Date.now(), origin });
      }
    }
    const prepared: { quote: Quote; price_label: string | null; deposit: number; address: string; travel_minutes: number }[] = [];
    for (const [index, item] of items.entries()) {
      const address = item.mode === 'domicile' ? (page?.salon_address?.trim() || (hasCalendar ? DOMICILE_ADDRESS : 'Chez le professionnel')) : item.address!.trim();
      let travel_minutes = 0;
      if (item.mode === 'deplacement') {
        const key = addressKey(address);
        const destination = await locate(address);
        if (!destination) return fail(index, 'Adresse introuvable. Vérifie-la (numéro, rue, ville).');
        const m = trips.get(key) ?? (origin ? await travelMinutes(origin, destination) : 0);
        if (m === null) return fail(index, 'Adresse introuvable. Vérifie-la (numéro, rue, ville).');
        trips.set(key, m);
        travel_minutes = m;
      }
      const service = services.get(item.service_id)!;
      const q = quote(service, item.mode, item.date, item.time, today, pricing, travel_minutes, hasCalendar ? DOMICILE_OFFERS : null);
      if (!q) return fail(index, 'Cette prestation n’est pas proposée pour ce lieu');
      const price_label = hasCalendar && item.mode === 'domicile' ? null : service.price_label;
      prepared.push({ quote: q, price_label, deposit: status === 'pending' ? depositFor(q.total) : 0, address, travel_minutes });
    }
    if (input.action === 'quote') {
      const { quote, price_label, deposit, travel_minutes } = prepared[0];
      return res({ quote, price_label, status, deposit, travel_minutes });
    }
    if (plan === 'free') {
      for (const indices of bookingMonths(items).values()) {
        const { data: used, error } = await db.rpc('blade_month_booking_count', { p_provider: provider.id, p_day: items[indices[0]].date });
        if (error || used == null || !Number.isInteger(Number(used))) throw new Error('Quota indisponible');
        const left = Math.max(0, FREE_MONTHLY_BOOKINGS - Number(used));
        if (indices.length > left) return fail(indices[left], 'Ce professionnel a atteint sa limite de réservations en ligne pour ce mois. Contacte-le directement pour prendre rendez-vous.', 409, 'plan_limit');
      }
    }
    if (!PHONE_OK(input.phone)) return res({ error: 'Numéro de téléphone invalide' }, 400);
    if (page?.booking_rules && input.rules_ack !== true) return res({ error: 'Accepte les conditions du professionnel pour réserver' }, 400);
    const checked = checkAnswers((page?.custom_questions ?? []) as Question[], input.answers);
    if (checked.error) return res({ error: checked.error }, 400);
    const answers = checked.rows ?? [];
    const since = (ms: number) => new Date(Date.now() - ms).toISOString();
    const counts = await Promise.all([3600e3, 86400e3].map(ms =>
      db.from('bookings').select('id', { count: 'exact', head: true }).ilike('client_email', email).gte('created_at', since(ms))));
    if (counts.some(c => c.error || c.count == null)) throw new Error('Quota indisponible');
    if (counts[0].count! + items.length > 6 || counts[1].count! + items.length > 10) {
      return res({ error: 'Tu peux réserver 6 rendez-vous par heure et 10 en 24 h. Réduis ta sélection ou réessaie plus tard.' }, 429);
    }
    const rows = items.map(({ service_id, mode, date, time, person }, index) => {
      const { quote: q, price_label, address, deposit } = prepared[index];
      const notes = [`Réservé via BLADE · ${modeLabel(mode, proName)}`, deposit ? `Acompte attendu : ${deposit} €` : null,
        price_label ? `Tarif annoncé : ${price_label}` : null, person ? `Pour : ${person}` : null, ...answers.map(a => `${a.label} : ${a.answer}`), input.notes || null].filter(Boolean).join('\n');
      return {
        blade_duration_minutes: durations[index], service_id, provider_id: provider.id, client_name: input.name, client_email: email, client_phone: input.phone,
        client_address: address, appointment_date: date, appointment_time: time, status, total_price: q.total,
        travel_fee: q.travel, deposit_paid: false, notes, answers: answers.length ? answers : null,
      };
    });
    const changed = await checkSlots();
    if (changed) return changed;
    const { data: bookings, error } = await db.from('bookings').insert(rows).select('id,status');
    if (error || !bookings?.length) { console.error('insert', error?.code); return res({ error: 'La réservation n’a pas pu être enregistrée' }, 500); }

    const bookingIds = bookings.map(b => b.id);
    const many = input.action === 'create_many';
    const estimated = prepared.some(item => !!item.price_label);
    const { total, deposit } = many ? bookingTotals(prepared) : { total: prepared[0].quote.total, deposit: prepared[0].deposit };
    let emailSent = false;
    // Une erreur après insertion ne doit pas inciter à réserver deux fois.
    try {
      const { data: existing } = await db.from('clients').select('id').ilike('email', email).limit(1);
      if (!existing?.length) await db.from('clients').insert({ email, name: input.name, phone: input.phone, address: mode === 'deplacement' ? prepared[0].address : null, provider_id: provider.id });
    } catch { console.warn('Fiche client non enregistrée'); }
    if (provider.opt_auto_emails) try {
      const key = [...bookingIds].sort().join('-');
      const details = items.map(({ person, mode, date, time }, index) => {
        const { quote: q, price_label, address, deposit } = prepared[index];
        const fields: [string, string][] = [['Professionnel', proName]];
        if (many || person) fields.push(['Pour', person || input.name]);
        fields.push(['Prestation', q.label], ['Lieu', `${modeLabel(mode, proName)} — ${address}`], ['Date', frDate(date)], ['Heure', time]);
        if (price_label) fields.push(['Tarif annoncé', price_label]);
        fields.push([price_label ? 'Total estimé' : 'Total', `${q.total} €`]);
        if (deposit) fields.push(['Acompte', `${deposit} €`]);
        return detailRows(fields);
      }).join('') + (many ? detailRows([[estimated ? 'Total estimé' : 'Total général', `${total} €`], ['Total des acomptes', `${deposit} €`]]) : '');
      const confirmed = status === 'confirmed';
      const title = confirmed ? (many ? 'Rendez-vous confirmés' : 'Rendez-vous confirmé')
        : (many ? 'Réservations enregistrées — acomptes à régler' : 'Réservation enregistrée — acompte à régler');
      const message = confirmed
        ? `${many ? 'Tes rendez-vous' : 'Ton rendez-vous'} avec ${esc(proName)} ${many ? 'sont confirmés' : 'est confirmé'}.`
        : many ? 'Règle chaque acompte séparément dans « Mes rendez-vous ». Le professionnel confirmera chaque rendez-vous après réception.'
          : `Ta réservation est enregistrée. Elle sera confirmée dès que ${esc(proName)} aura reçu ton acompte de <strong>${deposit} €</strong>.`;
      const clientHtml = layout(title, `<p>Bonjour ${esc(input.name)},</p><p>${message}</p>${details}`,
        { label: confirmed || many ? 'Mes rendez-vous' : 'Payer l’acompte', url: `${BLADE_SITE}/client/rendez-vous` });
      const proTitle = many ? 'Nouveaux rendez-vous' : 'Nouveau rendez-vous';
      const proMessage = confirmed ? (many ? 'Les rendez-vous sont confirmés.' : 'Le rendez-vous est confirmé.')
        : many ? 'Confirme chaque rendez-vous après réception de son acompte.' : 'Le rendez-vous reste en attente jusqu’à ce que tu confirmes la réception de l’acompte.';
      const proHtml = layout(proTitle, `<p><strong>${esc(input.name)}</strong> (${esc(email)} · ${esc(input.phone)}) a réservé.</p>${details}${answers.length ? detailRows(answers.map(a => [a.label, a.answer] as [string, string])) : ''}<p>${proMessage}</p>`,
        { label: 'Ouvrir mon agenda', url: `${BLADE_SITE}/pro/${confirmed ? 'agenda' : 'paiements'}` });
      const sent = await Promise.all([
        sendEmail([email], `BLADE — ${confirmed || many ? title : 'Acompte à régler pour ton rendez-vous'}`, clientHtml, `blade-book-client-${key}`).catch(() => false),
        sendEmail([provider.email ?? ''], `BLADE — ${proTitle} : ${input.name.replace(/\p{Cc}/gu, ' ')}`, proHtml, `blade-book-provider-${key}`).catch(() => false),
      ]);
      emailSent = sent.some(Boolean);
    } catch { console.warn('Récapitulatif non envoyé'); }
    return res({ ...(many ? { booking_ids: bookingIds } : { booking_id: bookingIds[0] }), status: bookings[0].status, total, deposit, estimated, email_sent: emailSent });
  } catch {
    console.error('Échec de blade-booking');
    return res({ error: 'Erreur serveur' }, 500);
  }
});
