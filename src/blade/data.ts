// BLADE read-only data layer: reads the shared LCSBARBER database. Never writes.
import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js';
import type { SlotRequestInput } from './request-model';
import type { PublicProvider } from './discovery-model';
import type { PublicPage } from './customization-data';
import { allowedModes, addDaysIso, parisClock, requestDays, type BusyCalendar, type BusyInterval } from '../../supabase/functions/_shared/blade-booking-rules';
import type { ProviderAccount } from './provider-admin-model';
import { communesOf, matchCommune, parseCity } from './location-model';
import type { MissingProfile } from '../../supabase/functions/_shared/blade-profile-reminder';
import { supabase } from '@/integrations/supabase/client';

export type Service = { id: string; name: string; description: string | null; price: number; price_label?: string | null; duration_minutes: number; duration_domicile_minutes?: number | null; category_id?: string | null };
export type Review = { id: string; client_name: string; rating: number; comment: string | null; created_at: string };
export type Booking = { id: string; client_name: string; client_email: string; appointment_date: string; appointment_time: string; status: string; total_price: number; client_address: string | null; provider_id?: string | null; deposit_paid?: boolean; services: { name: string } | null };
export type Client = { id: string; name: string; email: string; phone: string | null; address: string | null };
type Rule = { day_of_week: number; start_time: string; end_time: string; is_available: boolean; mode: string };
type Override = { date: string; start_time: string | null; end_time: string | null; is_available: boolean; mode: string };

type State<T> = { data: T | null; loading: boolean; error: string | null };
function useRead<T>(load: () => Promise<T>, deps: unknown[] = [], keepOnError = false): State<T> {
  const [state, setState] = useState<State<T>>({ data: null, loading: true, error: null });
  useEffect(() => {
    let alive = true;
    setState(s => ({ ...s, loading: true }));
    load().then(data => alive && setState({ data, loading: false, error: null }))
      .catch(e => alive && setState(s => ({ data: keepOnError ? s.data : null, loading: false, error: e?.message || 'Erreur de chargement' })));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}
const unwrap = <T,>({ data, error }: { data: T | null; error: { message: string } | null }) => { if (error) throw new Error(error.message); return (data ?? []) as T; };

export function usePublicProviders() {
  return useRead<PublicProvider[]>(async () => {
    const { data, error } = await (supabase as SupabaseClient).rpc('blade_public_providers');
    if (error && !['PGRST202', '42883'].includes(error.code)) throw error;
    if (!error) {
      if (!Array.isArray(data)) throw new Error('Résultats indisponibles');
      if (!data.length || typeof data[0].complete === 'boolean') return data;
    }
    // Ancienne version : conserver la fiche LCS et respecter la liste publique si disponible.
    const lcs = await rpc<PublicPage | null>('blade_public_page', { p_provider: null });
    if (!lcs) return [];
    const visible = error
      ? await rpc<boolean>('blade_provider_visible', { p_provider: lcs.provider_id })
      : data.some((p: PublicProvider) => p.provider_id === lcs.provider_id);
    if (!visible) return [];
    const modes = allowedModes(lcs.page?.booking_modes);
    return [{
      provider_id: lcs.provider_id, name: lcs.name, city: lcs.page?.city || 'Puiseux-en-France',
      zone: null, latitude: null, longitude: null, trades: lcs.trades ?? [],
      home: modes.includes('deplacement'), near: modes.includes('domicile'),
      photo_path: lcs.page?.logo_path ?? null, logo_style: lcs.page?.logo_style,
    }];
  });
}

export type ProviderService = Service & { is_active: boolean };
export type ProviderClient = Client & { is_blacklisted: boolean; unpaid_amount: number };
export type ProviderBooking = Booking & { service_id: string; blade_duration_minutes: number | null; client_id: string | null; city_normalized: string | null; client_phone: string; notes: string | null };
export type ProviderWork = { id: string; name: string; client_name: string | null; client_id: string | null; booking_id: string | null; amount: number; prestation_date: string; notes: string | null };
export type ProviderTemplate = { id: string; template_type: string; subject: string; html_content: string };
export type ProviderBundle = { provider_id: string; services: ProviderService[]; categories?: import('./service-categories-model').ServiceCategory[]; pricing: { id:string; setting_key:string; setting_value:number }[]; clients: ProviderClient[]; bookings: ProviderBooking[]; work: ProviderWork[]; templates: ProviderTemplate[]; merges: { merged_email:string; target_email:string; original_client_name:string }[] };
export function useProviderData({ session, provider, ready }: ReturnType<typeof useSession>, navigation: string, refresh: number) {
  const isAdmin = provider?.status === 'active';
  const state = useRead(async () => {
    if (!ready || !session || !isAdmin) return null;
    const { data, error } = await (supabase as SupabaseClient).rpc('blade_provider_bundle');
    if (error) throw new Error('Le rattachement de vos données n’est pas encore disponible. Il nécessite l’acceptation du brouillon et la vérification des anciennes lignes.');
    return data as ProviderBundle;
  }, [session?.user.id, provider?.id, isAdmin, ready, navigation, refresh], true);
  const data = isAdmin && state.data?.provider_id === provider?.id ? state.data : null;
  return { ...state, data, ready, signedIn: Boolean(session), isAdmin };
}
export async function saveProviderRecord(providerId: string, entity: string, id: string | null, values: Record<string, unknown>) {
  const { error } = await (supabase as SupabaseClient).rpc('blade_save_record', { p_provider: providerId, p_entity: entity, p_id: id, p_values: values });
  if (error) throw new Error(error.message);
}
// Catégories de prestations : écrites seulement par les RPC propriétaires (supabase/staged/categories-prestations).
async function categoryRpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await (supabase as SupabaseClient).rpc(fn, args);
  if (error) {
    if (error.code === 'PGRST202') throw new Error('Les catégories ne sont pas encore activées.');
    if (/Category exists/.test(error.message)) throw new Error('Cette catégorie existe déjà.');
    if (/Category limit reached/.test(error.message)) throw new Error('Tu as atteint la limite de 30 catégories.');
    throw new Error('Enregistrement impossible. Réessaie.');
  }
  return data;
}
export const saveServiceCategory = (id: string | null, name: string) => categoryRpc('blade_save_service_category', { p_id: id, p_name: name }) as Promise<string>;
export const deleteServiceCategory = (id: string) => categoryRpc('blade_delete_service_category', { p_id: id });
export const reorderServiceCategories = (ids: string[]) => categoryRpc('blade_reorder_service_categories', { p_ids: ids });
export function useProviderVehicle(refresh = 0) {
  const { session, provider } = useSession();
  const isAdmin = provider?.status === 'active';
  return useRead(async () => {
    if (!session || !isAdmin) return null;
    const vehicles = unwrap<import('@/lib/vehicle').Vehicle[]>(await supabase.from('vehicles').select('*').eq('owner_id', session.user.id).order('is_default', { ascending:false }));
    const ids = vehicles.map(v => v.id);
    if (!ids.length) return { vehicles, readings:[], rules:[], events:[] };
    const [readings,rules,events] = await Promise.all([
      supabase.from('odometer_readings').select('*').in('vehicle_id',ids).order('reading_date',{ascending:false}).then(unwrap<import('@/lib/vehicle').OdometerReading[]>),
      supabase.from('vehicle_maintenance_rules').select('*').in('vehicle_id',ids).eq('is_active',true).then(unwrap<import('@/lib/vehicle').MaintenanceRule[]>),
      supabase.from('vehicle_maintenance_events').select('*').in('vehicle_id',ids).order('event_date',{ascending:false}).then(unwrap<import('@/lib/vehicle').MaintenanceEvent[]>),
    ]);
    return { vehicles,readings,rules,events };
  }, [session?.user.id,isAdmin,refresh]);
}
export async function saveVehicleReading(vehicleId:string,value:number,unit:string,date:string) {
  if (!Number.isFinite(value) || value < 0) throw new Error('Kilométrage invalide.');
  const { error } = await supabase.from('odometer_readings').insert({vehicle_id:vehicleId,value,unit,reading_date:date,source:'manual',confirmed:true});
  if (error) throw new Error(error.message);
}
export async function saveVehicleMaintenance(values: import('@/integrations/supabase/types').TablesInsert<'vehicle_maintenance_events'>) {
  const {error} = await supabase.from('vehicle_maintenance_events').insert(values); if(error)throw new Error(error.message);
}
export async function sendProviderEmail(providerId:string,templateId:string,clientId:string,bookingId:string|null) {
  const {data,error}=await supabase.functions.invoke('blade-send-template',{body:{provider_id:providerId,template_id:templateId,client_id:clientId,booking_id:bookingId}});
  if(error)throw new Error('Envoi indisponible ou refusé. Aucun envoi confirmé.');
  if(!data?.sent)throw new Error('Envoi non confirmé.');
}
// Coordonnées des villes. Les conditions du géocodage temporaire de Mapbox (mapbox.places) interdisent de
// stocker les résultats : rien n'est écrit dans le navigateur, seul un cache en mémoire de la page (1 heure)
// partage les appels simultanés et évite de redemander la même ville pendant la visite.
type CityPoint = { lat: number; lng: number };
const LEGACY_CITY_CACHE_KEY = 'blade-city-coords-v1';
const CITY_TTL = 36e5;
const cityCache = new Map<string, { at: number; p: Promise<CityPoint | null> }>();
const cityKey = (city: string) => city.trim().toLowerCase().replace(/\s+/g, ' ');
const validPoint = (lat: unknown, lng: unknown) => typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
/** Vide le cache des villes et l'ancien stockage navigateur (appelé au chargement et à la déconnexion). */
export function clearCityCache() { cityCache.clear(); try { localStorage.removeItem(LEGACY_CITY_CACHE_KEY); } catch { /* rien */ } }
clearCityCache();
export function geocodeProviderCity(city:string):Promise<CityPoint|null> {
  const key = cityKey(city);
  const hit = cityCache.get(key);
  if (hit && Date.now() - hit.at < CITY_TTL) return hit.p;
  const forget = () => { if (cityCache.get(key)?.p === p) cityCache.delete(key); };
  // Avec un code postal, la commune officielle suffit et lève les homonymes ; sinon, recherche par nom.
  const { name, cp } = parseCity(city);
  const official = cp ? communesOf(cp).then(list => matchCommune(list, name), () => null) : Promise.resolve(null);
  const p: Promise<CityPoint | null> = official.then(c => c ? { lat: c.lat, lng: c.lng } : byName());
  const byName = () => supabase.functions.invoke('geocode-city', { body: { city } }).then(({ data, error }) => {
    // Ville introuvable (404) : gardée comme les autres. Limite (429), erreur serveur ou réseau : jamais gardées.
    if (error && (error as { context?: { status?: number } }).context?.status === 404) return null;
    if (error || !validPoint(data?.lat, data?.lng)) { forget(); return null; }
    return { lat: Number(data.lat), lng: Number(data.lng) };
  }, () => { forget(); return null; });
  cityCache.set(key, { at: Date.now(), p });
  if (cityCache.size > 300) cityCache.delete(cityCache.keys().next().value!);
  return p;
}

type Account = { provider: ProviderAccount | null; is_superadmin: boolean };
const noAccount: Account = { provider: null, is_superadmin: false };
const accountCache = new Map<string, Promise<Account>>();
function loadAccount(userId: string): Promise<Account> {
  let p = accountCache.get(userId);
  if (!p) {
    // Une erreur (réseau) n'est pas gardée en mémoire : le prochain appel réessaie au lieu de traiter un pro comme un client.
    p = Promise.resolve((supabase as SupabaseClient).rpc('blade_my_provider')).then(({ data, error }) => { if (error) { accountCache.delete(userId); return noAccount; } return data ? data as Account : noAccount; }).catch(() => { accountCache.delete(userId); return noAccount; });
    accountCache.set(userId, p);
  }
  return p;
}
/** Re-read the signed-in provider account everywhere (after registration, link save, admin change). */
export function refreshAccount() { accountCache.clear(); window.dispatchEvent(new Event('blade-account-changed')); }

// Un compte créé depuis l'espace pro doit finir sur « Devenir prestataire », même si le lien de
// confirmation ou la connexion suivante passe par une autre page (accueil, connexion client).
// L'intention est gardée dans les métadonnées du compte (inscription par e-mail) ou, pour Google,
// sur l'appareil pendant 1 heure. Elle ne sert qu'à l'aiguillage : les droits pro restent décidés par le serveur.
const PRO_INTENT_KEY = 'blade-pro-intent';
const PRO_INTENT_TTL = 3600 * 1000;
export function markProIntent() { try { localStorage.setItem(PRO_INTENT_KEY, String(Date.now())); } catch { /* stockage indisponible */ } }
export function clearProIntent() { try { localStorage.removeItem(PRO_INTENT_KEY); } catch { /* stockage indisponible */ } }
function hasProIntent(s: Session | null) {
  if (!s) return false;
  if (s.user.user_metadata?.blade_space === 'pro') return true;
  try {
    const at = Number(localStorage.getItem(PRO_INTENT_KEY));
    if (at && Date.now() - at < PRO_INTENT_TTL) return true;
    clearProIntent(); return false;
  } catch { return false; }
}
/** « Continuer comme client » : abandonne l'inscription prestataire (appareil et compte). */
export async function dropProIntent() {
  clearProIntent();
  await supabase.auth.updateUser({ data: { blade_space: null } }).catch(() => undefined);
}

/** Efface la session gardée par le navigateur, même si Supabase ne la connaît plus (session fermée ailleurs). */
function clearStoredSession() {
  try { Object.keys(localStorage).filter(k => /^sb-.+-auth-token/.test(k)).forEach(k => localStorage.removeItem(k)); } catch { /* stockage indisponible */ }
}

/** Déconnexion, partout la même : fin de cette session (les autres appareils restent connectés), puis retour
 *  à l'accueil BLADE (rechargement complet, caches vidés). La session locale est effacée dans tous les cas,
 *  sinon une session déjà fermée côté serveur laisserait l'utilisateur « connecté » sans pouvoir sortir. */
export async function signOutToHome() {
  clearProIntent();
  clearCityCache();
  await Promise.race([
    supabase.auth.signOut({ scope: 'local' }).catch(() => undefined),
    new Promise(resolve => setTimeout(resolve, 3000)),
  ]);
  clearStoredSession();
  window.location.replace('/blade');
}

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [account, setAccount] = useState<Account>(noAccount);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let current: Session | null = null;
    const apply = async (s: Session | null) => {
      current = s;
      // Resolve roles and provider account before exposing the session so space guards never see a mismatched state.
      let admin = false; let acc = noAccount;
      if (s) {
        // Session fermée côté serveur (déconnexion sur un autre appareil) : on l'efface au lieu d'afficher un compte fantôme.
        const { error: userError } = await supabase.auth.getUser();
        if (userError && 'status' in userError && (userError.status === 401 || userError.status === 403)) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
          clearStoredSession();
          return;
        }
        const [{ data }, a] = await Promise.all([supabase.from('user_roles').select('role').eq('user_id', s.user.id).eq('role', 'admin'), loadAccount(s.user.id)]);
        admin = !!data?.length; acc = a;
      }
      setSession(s); setIsAdmin(admin); setAccount(acc);
      setReady(true);
    };
    const onChange = () => { void apply(current); };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((e, s) => { if (e === 'SIGNED_OUT') clearProIntent(); setTimeout(() => apply(s), 0); });
    supabase.auth.getSession().then(({ data }) => apply(data.session));
    window.addEventListener('blade-account-changed', onChange);
    return () => { subscription.unsubscribe(); window.removeEventListener('blade-account-changed', onChange); };
  }, []);
  const meta = session?.user.user_metadata ?? {};
  const fullName: string = meta.full_name || meta.name || '';
  const firstName = fullName.split(' ')[0] || '';
  const provider = account.provider;
  const isSuperadmin = account.is_superadmin;
  /** Account belongs to the professional space (LCS admin, superadmin or any registered provider). */
  const isPro = isAdmin || isSuperadmin || !!provider;
  /** Compte pas encore prestataire mais créé pour l'espace pro : on le mène vers « Devenir prestataire ». */
  const wantsPro = !isPro && hasProIntent(session);
  return { session, isAdmin, isSuperadmin, isPro, wantsPro, provider, ready, firstName, email: session?.user.email ?? '' };
}

export const useServices = () => useRead(async () => unwrap<Service[]>(await supabase.from('services').select('id,name,description,price,price_label,duration_minutes,duration_domicile_minutes').eq('is_active', true).order('price')));
export const useReviews = () => useRead(async () => {
  try { return unwrap<Review[]>(await (supabase as SupabaseClient).rpc('get_public_reviews')); }
  catch { /* Public read is staged only. Admins can still read the base table directly. */ }
  return unwrap<Review[]>(await supabase.from('reviews').select('id,client_name,rating,comment,created_at').order('created_at', { ascending: false }).limit(50));
});
export const useClients = (enabled: boolean) => useRead(async () => enabled ? unwrap<Client[]>(await supabase.from('clients').select('id,name,email,phone,address').order('name').limit(500)) : [], [enabled]);

const bookingCols = 'id,client_name,client_email,appointment_date,appointment_time,status,total_price,client_address,provider_id,deposit_paid,services(name)';
/** Admin: all bookings in range. Client: RLS limits rows to the signed-in email. */
export const useBookings = (enabled: boolean, from?: string, to?: string, refresh = 0) => useRead(async () => {
  if (!enabled) return [] as Booking[];
  let q = supabase.from('bookings').select(bookingCols).order('appointment_date').order('appointment_time');
  if (from) q = q.gte('appointment_date', from);
  if (to) q = q.lte('appointment_date', to);
  return unwrap<Booking[]>(await q.limit(500) as never);
}, [enabled, from, to, refresh]);

export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Opening slots (30 min) for the next `days` days, from calendar_settings + date_overrides. "00:00" end = midnight (24h). */
export function computeSlots(rules: Rule[], overrides: Override[], mode: 'domicile' | 'deplacement', start: Date, days: number) {
  const out: { date: string; times: string[] }[] = [];
  const fits = (m: string) => m === 'both' || m === mode;
  for (let i = 0; i < days; i++) {
    const d = new Date(start); d.setDate(d.getDate() + i);
    const iso = isoDate(d);
    const ov = overrides.filter(o => o.date === iso && fits(o.mode));
    const ranges = ov.length ? ov.filter(o => o.is_available && o.start_time && o.end_time).map(o => [o.start_time!, o.end_time!])
      : rules.filter(r => r.day_of_week === d.getDay() && r.is_available && fits(r.mode)).map(r => [r.start_time, r.end_time]);
    const times = new Set<string>();
    for (const [s, e] of ranges) { const end = toMin(e) === 0 ? 1440 : toMin(e); for (let m = toMin(s); m + 30 <= end; m += 30) times.add(toTime(m)); }
    if (times.size) out.push({ date: iso, times: [...times].sort() });
  }
  return out;
}
export const useAvailability = (mode: 'domicile' | 'deplacement') => useRead(async () => {
  const today = new Date();
  const first = parisClock(today).date;
  const calendars = await Promise.all([0, 46].map(offset =>
    loadRequestCalendar(addDaysIso(first, offset), addDaysIso(first, offset + 45))));
  if (!calendars.includes('legacy')) {
    return calendars.flatMap(calendar => calendar === 'legacy' ? [] : requestDays(calendar, mode, today))
      .filter(day => !day.disabled)
      .map(day => ({ date: day.date, times: day.slots.filter(slot => !slot.disabled).map(slot => slot.time) }));
  }
  const [rules, overrides] = await Promise.all([
    supabase.from('calendar_settings').select('day_of_week,start_time,end_time,is_available,mode').then(unwrap<Rule[]>),
    supabase.from('date_overrides').select('date,start_time,end_time,is_available,mode').gte('date', isoDate(today)).then(unwrap<Override[]>),
  ]);
  return computeSlots(rules, overrides, mode, today, 92);
}, [mode]);

export type PricingRules = { travel_free_minutes: number; travel_interval_minutes: number; travel_fee_per_interval: number; early_hour_threshold: number; early_hour_fee: number; late_hour_threshold: number; late_hour_fee: number; same_day_fee: number; sunday_fee: number };
export const defaultPricing: PricingRules = { travel_free_minutes: 20, travel_interval_minutes: 20, travel_fee_per_interval: 10, early_hour_threshold: 10, early_hour_fee: 5, late_hour_threshold: 20, late_hour_fee: 5, same_day_fee: 5, sunday_fee: 10 };
export const usePricingRules = () => useRead(async () => {
  const rows = unwrap<{ setting_key: string; setting_value: number }[]>(await supabase.from('pricing_settings').select('setting_key,setting_value'));
  const rules: Record<string, number> = { ...defaultPricing };
  for (const r of rows) if (r.setting_key in rules) rules[r.setting_key] = Number(r.setting_value);
  return rules as unknown as PricingRules;
});

export const fmtDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
export { fmtPrice } from './price-label';
export const statusLabel: Record<string, string> = { confirmed: 'Confirmé', pending: 'En attente', cancelled: 'Annulé', completed: 'Terminé' };

type SlotStatus = 'open' | 'refused' | 'info_requested' | 'completed';
export type SlotRequest = Omit<SlotRequestInput, 'request_id'> & {
  id: string; created_at: string; status?: SlotStatus; pro_note?: string | null; client_reply?: string | null;
};
type MySlotRequest = Pick<SlotRequest, 'requested_date' | 'requested_time' | 'mode' | 'message' | 'pro_note' | 'client_reply'> & { status: SlotStatus };
export type SlotAction = 'refuse' | 'ask_info';
export const useMySlotRequest = (id: string) => useRead(async () => {
  const { data, error } = await (supabase as SupabaseClient).rpc('blade_my_slot_request', { p_id: id });
  if (error || !data) throw new Error('Demande introuvable ou inaccessible avec ce compte.');
  return data as MySlotRequest;
}, [id]);

export async function decideSlotRequest(id: string, action: SlotAction, note: string) {
  await rpc<void>('blade_slot_request_decide', { p_id: id, p_action: action, p_note: note || null });
  return notifyBlade({ event: action === 'refuse' ? 'slot_request_refused' : 'slot_request_info', request_id: id }).catch(() => false);
}
export async function completeSlotRequest(id: string, reply: string) {
  await rpc<void>('blade_slot_request_complete', { p_id: id, p_reply: reply });
  return notifyBlade({ event: 'slot_request_completed', request_id: id }).catch(() => false);
}
// The staged table is intentionally not present in generated live schema types yet.
export const useSlotRequests = (enabled = true, from?: string, navigation = '', refresh = 0) => useRead(async () => {
  if (!enabled) return [];
  const query = (supabase as SupabaseClient).from('slot_requests')
    .select('*');
  if (from) query.gte('requested_date', from);
  const result = await query.order('created_at', { ascending: false }).limit(500);
  return unwrap<SlotRequest[]>(result);
}, [enabled, from, navigation, refresh]);
// Le serveur résout le destinataire LCS des demandes, sans exposer son identifiant de compte.
async function loadRequestCalendar(from: string, to: string): Promise<BusyCalendar | 'legacy'> {
  const { data, error } = await (supabase as SupabaseClient).rpc('blade_public_busy', {
    p_provider: null, p_from: from, p_to: to,
  });
  if (error?.code === 'PGRST202' || (error?.code === '42883' && error.message.includes('blade_public_busy'))) return 'legacy';
  if (error || !data) throw new Error('Impossible de charger les horaires.');
  return data as BusyCalendar;
}
export const useRequestCalendar = (from: string, to: string, refresh: number) =>
  useRead(() => loadRequestCalendar(from, to), [from, to, refresh]);

export type Unavailability = BusyInterval & { id: string; note: string | null };
export const useUnavailability = (refresh: number) =>
  useRead(() => rpc<Unavailability[]>('blade_my_unavailability'), [refresh]);
export const addUnavailability = (date: string, start: string | null, end: string | null, note: string) =>
  rpc<string>('blade_add_unavailability', { p_date: date, p_start: start, p_end: end, p_note: note });
export const removeUnavailability = (id: string) => rpc<void>('blade_remove_unavailability', { p_id: id });

export async function submitSlotRequest(input: SlotRequestInput): Promise<{ email_sent: boolean }> {
  const { data, error } = await supabase.functions.invoke('create-slot-request', { body: input });
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const details = await error.context.json().catch(() => null);
      throw new Error(details?.error ?? 'Demande non envoyée. Réessaie.');
    }
    throw new Error(error.message);
  }
  if (!data?.id) throw new Error('La demande n’a pas été enregistrée.');
  return { email_sent: data.email_sent === true };
}

// ---- BLADE provider accounts, superadmin and deposit links ----
const rpc = async <T,>(fn: string, args?: Record<string, unknown>): Promise<T> => {
  const { data, error } = await (supabase as SupabaseClient).rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
};
export const mediaEmails = (enabled?: boolean) => rpc<boolean>('blade_media_emails', { p_enabled: enabled ?? null });
export const publicVideos = () => rpc<(import('./landing-sections').ShowItem & { bookable: boolean })[]>('blade_public_videos');
/** Fire-and-forget automatic email; the server re-checks rights and the provider's email option. */
export async function notifyBlade(body: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await supabase.functions.invoke('blade-notify', { body });
  return !error && data?.email_sent === true;
}
/** Demande d'avis au client d'un rendez-vous passé (une seule par rendez-vous, vérifiée côté serveur). */
export async function requestClientReview(bookingId: string): Promise<'sent' | 'already' | 'optout' | 'not_past' | 'disabled' | 'failed'> {
  const { data, error } = await supabase.functions.invoke('blade-notify', { body: { event: 'review_request', booking_id: bookingId } });
  if (error) return 'failed';
  if (data?.email_sent === true) return 'sent';
  const reason = data?.reason;
  return reason === 'already' || reason === 'optout' || reason === 'not_past' ? reason : reason === 'emails_disabled' ? 'disabled' : 'failed';
}
/** Informations demandées à l'inscription d'un prestataire (lisibles par lui et par le superadmin seulement). */
export type ProviderSignup = { displayName: string; firstName: string; lastName: string; phone: string; instagram: string; snapchat: string; tiktok: string; previousMethod: string; switchReason: string };
export async function registerProvider(v: ProviderSignup, trades: import('./trades-model').Trade[] = []) {
  const handle = (x: string) => x.trim().replace(/^@+/, '') || null;
  await rpc('blade_register_provider', { p_display_name: v.displayName.trim(), p_first_name: v.firstName.trim(), p_last_name: v.lastName.trim(), p_phone: v.phone.trim(), p_instagram: handle(v.instagram), p_snapchat: handle(v.snapchat), p_tiktok: handle(v.tiktok) });
  // Métier enregistré avant le rafraîchissement du compte (qui quitte la page d'inscription) ; un échec n'annule pas l'inscription.
  if (trades.length) await rpc('blade_set_my_trades', { p_trades: trades }).catch(() => undefined);
  // Réponses aux deux questions de validation ; un échec n'annule pas l'inscription.
  await rpc('blade_save_signup_answers', { p_previous: v.previousMethod.trim(), p_reason: v.switchReason.trim() }).catch(() => undefined);
  clearProIntent();
  await notifyBlade({ event: 'provider_registered' });
  refreshAccount();
}
/** Métiers du prestataire connecté (blade_set_my_trades : seulement sa propre ligne, valeurs contrôlées par le serveur). */
export async function setMyTrades(trades: import('./trades-model').Trade[]) {
  await rpc('blade_set_my_trades', { p_trades: trades });
  refreshAccount();
}
export async function updateOwnProvider(displayName: string, revolut: string, stripe: string) {
  await rpc('blade_update_own_provider', { p_display_name: displayName, p_revolut_url: revolut.trim() || null, p_stripe_link_url: stripe.trim() || null });
  refreshAccount();
}
export type AdminProvider = { id: string; display_name: string | null; email: string | null; status: 'pending' | 'active' | 'suspended'; created_at: string; validated_at: string | null; last_active_at: string; opt_payment_links: boolean; opt_auto_emails: boolean; opt_searchable: boolean; has_revolut: boolean; has_stripe_link: boolean; is_self: boolean; clients: number; bookings: number; honored: number; first_name?: string | null; last_name?: string | null; phone?: string | null; instagram?: string | null; snapchat?: string | null; tiktok?: string | null };
export type AdminClient = { id: string; name: string; email: string; phone: string | null; created_at: string; provider_id: string | null; provider_name: string | null; honored: number };
export type AdminOverview = { providers: AdminProvider[]; clients: AdminClient[]; unattributed_clients: number; unattributed_bookings: number; honored_total: number; honored_clients: number };
export type SignupAnswers = Record<string, { previous_method: string | null; switch_reason: string | null }>;
/** Réponses aux questions d'inscription (superadmin) ; vide tant que la migration n'est pas appliquée. */
export const useSignupAnswers = (enabled: boolean, refresh = 0) => useRead(async () => {
  if (!enabled) return {} as SignupAnswers;
  const rows = await rpc<{ provider_id: string; previous_method: string | null; switch_reason: string | null }[]>('blade_admin_signup_answers').catch(() => []);
  return Object.fromEntries((rows ?? []).map(r => [r.provider_id, r])) as SignupAnswers;
}, [enabled, refresh]);
export const useAdminOverview = (enabled: boolean, refresh = 0) => useRead(async () => enabled ? rpc<AdminOverview>('blade_admin_overview') : null, [enabled, refresh]);
export type IncompleteProfile = {
  provider_id: string; name: string; city: string | null; missing: MissingProfile;
  last_sent_at: string | null; reminder_count: number; opted_out: boolean; pending: boolean;
};
export const useIncompleteProfiles = (refresh: number, enabled = true) =>
  useRead(async () => enabled ? rpc<IncompleteProfile[]>('blade_incomplete_profiles') : null, [refresh, enabled]);

type AdminPlan = 'free' | 'pro' | 'premium';
export type AdminSubscription = {
  provider_id: string; display_name: string | null; provider_status: string; stored_plan: AdminPlan; effective_plan: AdminPlan;
  status: string; current_period_end: string | null; cancel_at_period_end: boolean;
  comp_plan: 'pro' | 'premium' | null; comp_until: string | null; has_stripe: boolean;
};
export const useAdminSubscriptions = (enabled: boolean, refresh: number) =>
  useRead(async () => enabled ? rpc<AdminSubscription[]>('blade_admin_subscriptions') : null, [enabled, refresh]);
export const adminSetCompPlan = (provider: string, plan: AdminSubscription['comp_plan'], until: string | null) =>
  rpc('blade_admin_set_comp_plan', { p_provider: provider, p_plan: plan, p_until: until });

export type DeletePreview = {
  name: string; stripe_active: boolean; blocked_reason: string | null;
  counts: Record<'clients' | 'bookings' | 'upcoming' | 'services' | 'prestations' | 'reviews' | 'messages' | 'publications', number>;
};
export const adminDeletePreview = (provider: string) =>
  rpc<DeletePreview>('blade_admin_delete_preview', { p_provider: provider });

export async function adminDelete(provider: string, confirmName?: string): Promise<boolean> {
  const body = confirmName === undefined ? { action: 'purge_files', provider_id: provider }
    : { action: 'delete_provider', provider_id: provider, confirm_name: confirmName };
  const { data, error } = await supabase.functions.invoke('blade-admin', { body });
  if (error instanceof FunctionsHttpError) {
    const details = await error.context.json().catch(() => null);
    if (typeof details?.error === 'string') throw new Error(details.error);
  }
  if (error || data?.ok !== true || typeof data.files_purged !== 'boolean') throw new Error('Opération non confirmée. Actualise la page pour vérifier le compte.');
  return data.files_purged;
}

export async function remindProfile(providerId: string): Promise<string> {
  const { data, error } = await supabase.functions.invoke('blade-notify', {
    body: { event: 'profile_incomplete_reminder', provider_id: providerId },
  });
  if (error) throw new Error('Envoi non confirmé');
  if (data?.email_sent === true) return 'Relance envoyée.';
  switch (data?.reason) {
    case 'no_email': return 'Aucune adresse e-mail disponible.';
    case 'opted_out': return 'Ce prestataire ne souhaite plus recevoir de relances.';
    case 'ineligible': return 'Ce profil ne remplit plus les conditions de relance.';
    case 'cooldown': return 'Une relance vient d’être envoyée. Réessaie dans 5 minutes.';
    case 'pending': return 'Une relance est déjà en attente de confirmation.';
    default: return 'Échec de l’envoi.';
  }
}
export const profileRemindersStopped = (checkOnly: boolean) =>
  rpc<boolean>('blade_stop_profile_reminders', { p_check_only: checkOnly });

type Announcement = { id: string; title: string; body: string; created_at: string };
type Recipient = { provider_id: string; name: string };
export type AnnouncementTarget = Recipient & { has_email: boolean; opted_out: boolean };
export type AdminAnnouncement = Announcement & {
  recipients: (Recipient & { read_at: string | null; sent_at: string | null; failed_at: string | null; pending: boolean; email_requested: boolean })[];
};

async function announcementRpc<T>(fn: string, args: Record<string, unknown> = {}) {
  const { data, error } = await (supabase as SupabaseClient).rpc(fn, args);
  if (error?.code === 'PGRST202') throw new Error('Les notifications ne sont pas encore activées.');
  if (error?.code === '22023') throw new Error(error.message);
  if (error) throw new Error(fn === 'blade_admin_create_announcement'
    ? 'Création non confirmée. Vérifie l’historique avant de réessayer.'
    : 'Impossible de charger les notifications.');
  return data as T;
}

export const useAdminAnnouncements = (refresh: number) => useRead(() => Promise.all([
  announcementRpc<AdminAnnouncement[]>('blade_admin_announcements'),
  announcementRpc<AnnouncementTarget[]>('blade_admin_announcement_targets'),
]), [refresh]);
export const createAnnouncement = (title: string, body: string, providers: string[], email: boolean) =>
  announcementRpc<string>('blade_admin_create_announcement', { p_title: title, p_body: body, p_providers: providers, p_email: email });
export const useMyAnnouncements = (refresh: number) =>
  useRead(() => announcementRpc<Announcement[]>('blade_my_announcements'), [refresh]);
export const readAnnouncement = (id: string) => announcementRpc<void>('blade_read_announcement', { p_id: id });

export async function sendAnnouncement(id: string, providerId: string): Promise<string> {
  const { data, error } = await supabase.functions.invoke('blade-notify', {
    body: { event: 'announcement', announcement_id: id, provider_id: providerId },
  });
  if (!error && data?.email_sent === true) return 'E-mail envoyé.';
  const messages: Record<string, string> = {
    sent: 'E-mail déjà envoyé.', pending: 'En attente de confirmation. Vérifie l’historique.',
    opted_out: 'Désinscrit des e-mails.', no_email: 'Sans e-mail.',
    ineligible: 'Profil indisponible.', failed: 'Échec de l’envoi.',
    quota: 'Limite de 50 e-mails par jour atteinte. Renvoie les e-mails manquants demain.',
  };
  if (error || !messages[data?.reason]) throw new Error('Envoi non confirmé');
  return messages[data.reason];
}
/** Totaux calculés comme l'ancien admin LCS Barber (onglet Clients). */
export type LcsTotals = { clients: number; bookings: number; revenue: number; pending: number };
export const useLcsTotals = (enabled: boolean, refresh = 0) => useRead(async () => enabled ? rpc<LcsTotals>('blade_lcs_totals') : null, [enabled, refresh]);
export async function adminSetProvider(p: Pick<AdminProvider, 'id' | 'status' | 'opt_payment_links' | 'opt_auto_emails' | 'opt_searchable'>, statusChanged: boolean) {
  await rpc('blade_admin_set_provider', { p_provider: p.id, p_status: p.status, p_payment_links: p.opt_payment_links, p_auto_emails: p.opt_auto_emails, p_searchable: p.opt_searchable });
  if (statusChanged) await notifyBlade({ event: 'provider_status', provider_id: p.id });
  // Cartes de fidélité dans Google Wallet : actives ou expirées selon le nouveau statut du pro (sans effet si Wallet n'est pas configuré).
  if (statusChanged) void supabase.functions.invoke('blade-wallet', { body: { action: 'google_provider', provider_id: p.id } }).catch(() => undefined);
  refreshAccount();
}
export async function markDepositReceived(bookingId: string, method: 'revolut' | 'stripe_link' | 'autre') {
  await rpc('blade_mark_deposit_received', { p_booking: bookingId, p_method: method });
  return notifyBlade({ event: 'booking_confirmed', booking_id: bookingId });
}
export async function cancelProviderBooking(bookingId: string) {
  await rpc('blade_cancel_booking', { p_booking: bookingId });
  return notifyBlade({ event: 'booking_cancelled', booking_id: bookingId });
}
export type DepositLinks = { available: boolean; deposit_paid: boolean; status: string; provider_name?: string; revolut_url?: string | null; stripe_link_url?: string | null } | null;
export const getDepositLinks = (bookingId: string) => rpc<DepositLinks>('blade_booking_deposit_links', { p_booking: bookingId });
// Pourboires : lien du prestataire (plan Premium), proposé au client jusqu'à 30 jours après son rendez-vous.
export type MyTipLink = { tip_url: string | null; allowed: boolean } | null;
export const getMyTipLink = () => rpc<MyTipLink>('blade_my_tip_link');
export const setMyTipLink = (url: string) => rpc<MyTipLink>('blade_set_tip_link', { p_url: url.trim() || null });
export type TipOffer = { booking_id: string; appointment_date: string; provider_name: string | null; service_name?: string | null; tip_url: string };
export const getMyTipOffers = () => rpc<TipOffer[] | null>('blade_my_tip_links');
/** Cartes de fidélité utilisées et limite du plan (50 en Pro, null en Premium, 0 en Découverte). */
export type LoyaltyUsage = { used: number; limit: number | null };
export const getMyLoyaltyUsage = () => rpc<LoyaltyUsage>('blade_my_loyalty_usage');

// ---- BLADE client booking (server recomputes slots, price and status) ----
export type BookingQuote = { price_label?: string | null; quote: import('../../supabase/functions/_shared/blade-booking-rules').Quote; status: 'pending' | 'confirmed'; deposit: number; travel_minutes: number };
export type BookingCreated = { estimated?: boolean; booking_id: string; status: 'pending' | 'confirmed'; total: number; deposit: number; email_sent: boolean };
export type BookingsCreated = Omit<BookingCreated, 'booking_id'> & { booking_ids: string[] };
export async function bladeBooking<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('blade-booking', { body });
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const details = await error.context.json().catch(() => null);
      throw Object.assign(new Error(details?.error ?? 'Service indisponible. Réessaie.'), { index: details?.index });
    }
    throw new Error('Connexion impossible. Réessaie.');
  }
  return data as T;
}
