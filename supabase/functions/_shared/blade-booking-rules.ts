// Pure BLADE booking rules shared by the browser (quotes, slot lists) and the
// blade-booking server function (authoritative checks). No runtime imports.

export type Mode = 'domicile' | 'deplacement';
export function serviceDuration(service: { duration_minutes: number; duration_domicile_minutes?: number | null }, mode: Mode | null): number {
  const onSite = service.duration_domicile_minutes;
  if (mode === 'domicile' && onSite != null && onSite > 0) return onSite;
  return service.duration_minutes > 0 ? service.duration_minutes : 30;
}

export type Rule = { day_of_week: number; start_time: string; end_time: string; is_available: boolean; mode: string };
export type Override = { date: string; start_time: string | null; end_time: string | null; is_available: boolean; mode: string };
export type Pricing = {
  travel_free_minutes: number; travel_interval_minutes: number; travel_fee_per_interval: number;
  early_hour_threshold: number; early_hour_fee: number; late_hour_threshold: number; late_hour_fee: number;
  same_day_fee: number; sunday_fee: number;
};

export const DEFAULT_PRICING: Pricing = {
  travel_free_minutes: 20, travel_interval_minutes: 20, travel_fee_per_interval: 10,
  early_hour_threshold: 10, early_hour_fee: 5, late_hour_threshold: 20, late_hour_fee: 5, same_day_fee: 5, sunday_fee: 10,
};

/** "Le client se déplace" address and reduced prices of LCS Barber (no travel fee). */
export const DOMICILE_ADDRESS = 'Imp. des Hirondelles Prolongée, 95380 Puiseux-en-France';
// Les réservations en ligne sur place peuvent contenir l’adresse du salon.
export function bookingAtHome(address: string | null, salon: string | null) {
  const place = address?.trim();
  return !!place && place !== salon?.trim() && place !== DOMICILE_ADDRESS && place !== 'Chez le professionnel';
}
export const DOMICILE_OFFERS: Record<string, { label: string; price: number }> = {
  'Contours': { label: 'Contours', price: 10 },
  'Coupe classique': { label: 'Coupe', price: 15 },
  'Coupe + barbe': { label: 'Coupe + barbe', price: 20 },
};
export const MODE_LABEL: Record<Mode, string> = { domicile: 'Le client se déplace', deplacement: 'LCS Barber se déplace' };

const fits = (ruleMode: string, mode: Mode) => ruleMode === 'both' || ruleMode === mode;
const toMin = (t: string) => { const [h, m] = t.slice(0, 5).split(':').map(Number); return h * 60 + m; };
const toTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Weekday (0 = Sunday) of an ISO date, independent of the runtime timezone. */
export const weekday = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();

const parisFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export function parisClock(at: Date) {
  const parts = parisFormat
    .formatToParts(at).reduce<Record<string, string>>((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
function parisOffsetMinutes(at: Date): number {
  const { date, time } = parisClock(at);
  const wall = Date.parse(`${date}T${time}:00Z`);
  return Math.round((wall - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

/** Exact instant of a Paris wall-clock date and time (appointments are stored in Paris time), whatever the runtime timezone. */
export function parisInstant(iso: string, time: string): Date {
  const [y, mo, d] = iso.split('-').map(Number);
  const [h, mi] = time.slice(0, 5).split(':').map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  const first = asUtc - parisOffsetMinutes(new Date(asUtc)) * 60000;
  return new Date(asUtc - parisOffsetMinutes(new Date(first)) * 60000);
}

/** ISO date shifted by a number of days. */
export const addDaysIso = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** 30-minute start times open on a date for a mode. Same semantics as the LCSBARBER slot picker:
 * a closed override without hours blocks the day; timed overrides replace the weekly rules; "00:00" end = midnight. */
export function slotsForDate(rules: Rule[], overrides: Override[], mode: Mode, iso: string): string[] {
  const day = overrides.filter(o => o.date === iso);
  if (day.some(o => !o.is_available && !o.start_time && fits(o.mode, mode))) return [];
  const timed = day.filter(o => o.is_available && o.start_time && o.end_time);
  const ranges: [string, string][] = timed.length
    ? timed.filter(o => fits(o.mode, mode)).map(o => [o.start_time!, o.end_time!])
    : rules.filter(r => r.is_available && r.day_of_week === weekday(iso) && fits(r.mode, mode)).map(r => [r.start_time, r.end_time]);
  const out = new Set<string>();
  for (const [s, e] of ranges) {
    const start = toMin(s); let end = toMin(e); if (end <= start) end = 1440;
    for (let m = start; m < end; m += 30) out.add(toTime(m));
  }
  return [...out].sort();
}

export type BusyInterval = { starts_at: string; ends_at: string };
export type CartSlot = { date: string; time: string; duration: number };
export const CART_CONFLICT = "Deux rendez-vous de ta sélection se chevauchent. Change l'heure de l'un d'eux.";

// Les instants parisiens couvrent aussi minuit et les changements d’heure.
export function cartConflict(cart: CartSlot[], candidate: CartSlot): boolean {
  if (!cart.length) return false;
  const start = parisInstant(candidate.date, candidate.time).getTime();
  return cart.some(item => {
    const other = parisInstant(item.date, item.time).getTime();
    return start < other + item.duration * 60000 && other < start + candidate.duration * 60000;
  });
}

export function bookingMonths(items: { date: string }[]) {
  const months = new Map<string, number[]>();
  items.forEach(({ date }, index) => {
    const month = date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(index);
  });
  return months;
}

export function bookingTotals(items: { quote: Quote; deposit: number }[]) {
  const sum = (values: number[]) => values.reduce((n, v) => n + Math.round(v * 100), 0) / 100;
  return { total: sum(items.map(i => i.quote.total)), deposit: sum(items.map(i => i.deposit)) };
}
export type BusyCalendar = {
  busy: BusyInterval[];
  days: { date: string; ranges: { start: string; end: string; mode: BookingModes }[] }[];
};

// Intervalles semi-ouverts : finir au début d’une absence reste possible.
export function bookableSlots(open: string[], taken: string[], iso: string, todayIso: string, nowMinutes: number,
  intervals: BusyInterval[] = [], duration = 30): string[] {
  if (!open.length || iso < todayIso) return [];
  const busy = new Set(taken.map(t => t.slice(0, 5)));
  const blocks = intervals.map(b => [Date.parse(b.starts_at), Date.parse(b.ends_at)]);
  // Sur trois mois, réserver les conversions Intl par créneau aux jours de changement d’heure.
  const midnight = parisInstant(iso, '00:00').getTime();
  const next = parisInstant(addDaysIso(iso, 1), '00:00').getTime();
  const regular = next - midnight === 86400000;
  return open.filter(t => {
    if (busy.has(t) || (iso === todayIso && toMin(t) <= nowMinutes)) return false;
    const start = regular ? midnight + toMin(t) * 60000 : parisInstant(iso, t).getTime();
    if (!regular && parisClock(new Date(start)).time !== t) return false;
    const end = start + duration * 60000;
    return !blocks.some(([a, b]) => start < b && end > a);
  });
}

export function requestDays(calendar: BusyCalendar, mode: Mode, now: Date) {
  const today = parisClock(now);
  return calendar.days.map(({ date, ranges }) => {
    const times = new Set<string>();
    for (const range of ranges) {
      if (!fits(range.mode, mode)) continue;
      const end = toMin(range.end) || 1440;
      for (let m = toMin(range.start); m + 30 <= end; m += 30) times.add(toTime(m));
    }
    const open = [...times].sort();
    const free = new Set(bookableSlots(open, [], date, today.date, toMin(today.time), calendar.busy));
    return { date, disabled: !free.size, slots: open.map(time => ({ time, disabled: !free.has(time) })) };
  });
}

export function travelFee(durationMinutes: number, p: Pricing): number {
  if (!durationMinutes || durationMinutes < p.travel_free_minutes) return 0;
  return Math.floor(durationMinutes / p.travel_interval_minutes) * p.travel_fee_per_interval;
}

/** Half of the total, 10 € minimum when the total is under 20 € (LCS Barber rule). */
export function depositFor(total: number): number {
  if (!total || total <= 0) return 0;
  if (total < 20) return 10;
  return Math.round((total / 2) * 100) / 100;
}

export type Quote = { label: string; base: number; hourly: number; sameDay: number; sunday: number; travel: number; total: number };

/** Price breakdown. "Le client se déplace": reduced price + hourly supplement only.
 * "LCS Barber se déplace": catalogue price + hourly, same-day, Sunday and travel fees. Returns null when the service is not offered in that mode. */
export function quote(service: { name: string; price: number }, mode: Mode, iso: string, time: string, todayIso: string, p: Pricing, travelMinutes = 0,
  domicileOffers: Record<string, { label: string; price: number }> | null = DOMICILE_OFFERS): Quote | null {
  // domicileOffers = null: the provider has no reduced "sur place" prices, the catalogue price applies.
  const catalogue = { label: service.name, price: Number(service.price) };
  const offer = mode === 'domicile' ? (domicileOffers ? domicileOffers[service.name] : catalogue) : catalogue;
  if (!offer) return null;
  const hour = Number(time.slice(0, 2));
  let hourly = 0;
  if (hour < p.early_hour_threshold) hourly += (p.early_hour_threshold - hour) * p.early_hour_fee;
  if (hour >= p.late_hour_threshold) hourly += (hour - (p.late_hour_threshold - 1)) * p.late_hour_fee;
  const sameDay = mode === 'deplacement' && iso === todayIso ? p.same_day_fee : 0;
  const sunday = mode === 'deplacement' && weekday(iso) === 0 ? p.sunday_fee : 0;
  const travel = mode === 'deplacement' ? travelFee(travelMinutes, p) : 0;
  return { label: offer.label, base: offer.price, hourly, sameDay, sunday, travel, total: offer.price + hourly + sameDay + sunday + travel };
}

/** A BLADE booking waits for the provider's deposit confirmation only when the provider can collect it by link. */
export function initialStatus(p: { opt_payment_links: boolean; revolut_url: string | null; stripe_link_url: string | null }): 'pending' | 'confirmed' {
  return p.opt_payment_links && Boolean(p.revolut_url || p.stripe_link_url) ? 'pending' : 'confirmed';
}

export const PHONE_OK = (v: string) => v.replace(/\D/g, '').length >= 10 && v.replace(/\D/g, '').length <= 15;

// ---- Provider booking customization ----
export type BookingModes = 'both' | Mode;
export type StepOrder = 'service' | 'place' | 'date';
export type StepKey = 'service' | 'place' | 'date' | 'time' | 'recap';
export type Question = { id: string; label: string; type: 'text' | 'choice' | 'yesno'; required: boolean; options?: string[] };

export const allowedModes = (m: BookingModes | null | undefined): Mode[] => m === 'domicile' || m === 'deplacement' ? [m] : ['domicile', 'deplacement'];

/** Booking steps in the provider's chosen order. The place step disappears when only one place is offered. */
export function stepsFor(order: StepOrder | null | undefined, modes: BookingModes | null | undefined): StepKey[] {
  const base: StepKey[] = order === 'place' ? ['place', 'service', 'date', 'time'] : order === 'date' ? ['place', 'date', 'time', 'service'] : ['service', 'place', 'date', 'time'];
  return [...(allowedModes(modes).length === 1 ? base.filter(s => s !== 'place') : base), 'recap'];
}

/** Validates the client's answers to the provider's questions; returns the rows to store or the first error. */
export function checkAnswers(questions: Question[] | null | undefined, answers: Record<string, unknown> | null | undefined): { rows: { id: string; label: string; answer: string }[]; error?: undefined } | { error: string; rows?: undefined } {
  const rows: { id: string; label: string; answer: string }[] = [];
  for (const q of questions ?? []) {
    const raw = answers?.[q.id];
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) { if (q.required) return { error: `Réponds à la question « ${q.label} »` }; continue; }
    if (v.length > 300) return { error: `Réponse trop longue pour « ${q.label} » (300 caractères max)` };
    if (q.type === 'choice' && !(q.options ?? []).includes(v)) return { error: `Réponse invalide pour « ${q.label} »` };
    if (q.type === 'yesno' && v !== 'Oui' && v !== 'Non') return { error: `Réponse invalide pour « ${q.label} »` };
    rows.push({ id: q.id, label: q.label, answer: v });
  }
  return { rows };
}

export const modeLabel = (mode: Mode, providerName: string) => mode === 'domicile' ? 'Le client se déplace' : `${providerName} se déplace`;
