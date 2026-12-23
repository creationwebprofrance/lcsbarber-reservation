// Agenda pro : calculs purs (jours affichés, plages d'un jour, ajouts et retraits), partagés par l'écran et ses tests.
// Même règle que blade-booking (slotsForDate) : des horaires spéciaux datés remplacent la semaine type ce jour-là,
// une fermeture (sans heures) ferme la journée.
import { WEEK_ORDER, emptyWeek, rangeError, weekError, type HoursMode, type HoursRange, type HoursRule, type Week } from './hours-model';

export type AgendaRule = HoursRule;
export type AgendaOverride = { id: string; date: string; is_available: boolean; start_time: string | null; end_time: string | null; mode: HoursMode };
export type AgendaHours = { legacy: boolean; rules: AgendaRule[]; overrides: AgendaOverride[] };
/** week = semaine type, day = horaires spéciaux ce jour-là, closed = journée fermée. */
export type DaySource = 'week' | 'day' | 'closed';
export type DayPlan = { source: DaySource; ranges: HoursRange[] };
export type AgendaView = 'Jour' | 'Semaine' | 'Mois';

export const STEP = 30;
export const toMin = (t: string) => { const [h, m] = t.slice(0, 5).split(':').map(Number); return h * 60 + m; };
export const endMin = (t: string) => toMin(t) === 0 ? 1440 : toMin(t);
export const toTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const hhmm = (t: string | null) => t == null ? null : String(t).slice(0, 5);
const byStart = (a: HoursRange, b: HoursRange) => toMin(a.start_time) - toMin(b.start_time);

export function isoOf(d: Date) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function parseIso(iso: string) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
export function addDays(iso: string, n: number) { const d = parseIso(iso); d.setDate(d.getDate() + n); return isoOf(d); }
export const weekdayOf = (iso: string) => parseIso(iso).getDay();
export function mondayOf(iso: string) { return addDays(iso, -((weekdayOf(iso) + 6) % 7)); }

/** Dates affichées : 1 jour, la semaine du lundi au dimanche, ou la grille du mois (semaines complètes). */
export function visibleDates(view: AgendaView, anchor: string): string[] {
  if (view === 'Jour') return [anchor];
  if (view === 'Semaine') { const m = mondayOf(anchor); return Array.from({ length: 7 }, (_, i) => addDays(m, i)); }
  const first = `${anchor.slice(0, 7)}-01`;
  const start = mondayOf(first);
  const d = parseIso(first); const last = isoOf(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  const out: string[] = [];
  for (let x = start; x <= last || out.length % 7; x = addDays(x, 1)) out.push(x);
  return out;
}
/** Période suivante ou précédente. */
export function shift(view: AgendaView, anchor: string, dir: 1 | -1) {
  if (view === 'Jour') return addDays(anchor, dir);
  if (view === 'Semaine') return addDays(anchor, 7 * dir);
  const d = parseIso(anchor); return isoOf(new Date(d.getFullYear(), d.getMonth() + dir, 1));
}

export function normalizeHours(raw: unknown): AgendaHours {
  const o = (raw ?? {}) as Partial<AgendaHours>;
  const mode = (m: unknown): HoursMode => m === 'domicile' || m === 'deplacement' ? m : 'both';
  return {
    legacy: o.legacy === true,
    rules: (o.rules ?? []).map(r => ({ day_of_week: Number(r.day_of_week), start_time: hhmm(r.start_time)!, end_time: hhmm(r.end_time)!, mode: mode(r.mode) })),
    overrides: (o.overrides ?? []).map(x => ({ id: String(x.id), date: String(x.date).slice(0, 10), is_available: x.is_available === true, start_time: hhmm(x.start_time), end_time: hhmm(x.end_time), mode: mode(x.mode) })),
  };
}

/** Plages ouvertes d'une date, avec leur origine. */
export function dayPlan(h: AgendaHours, iso: string): DayPlan {
  const day = h.overrides.filter(o => o.date === iso);
  const timed = day.filter(o => o.is_available && o.start_time && o.end_time).map(o => ({ start_time: o.start_time!, end_time: o.end_time!, mode: o.mode }));
  if (timed.length) return { source: 'day', ranges: timed.sort(byStart) };
  if (day.some(o => !o.is_available)) return { source: 'closed', ranges: [] };
  const wd = weekdayOf(iso);
  return { source: 'week', ranges: h.rules.filter(r => r.day_of_week === wd).map(({ start_time, end_time, mode }) => ({ start_time, end_time, mode })).sort(byStart) };
}

/** Plage qui contient l'heure donnée (début inclus, fin exclue). */
export function rangeAt(ranges: HoursRange[], time: string): HoursRange | null {
  const m = toMin(time);
  return ranges.find(r => m >= toMin(r.start_time) && m < endMin(r.end_time)) ?? null;
}
export const sameRange = (a: HoursRange, b: HoursRange) => a.start_time === b.start_time && a.end_time === b.end_time && a.mode === b.mode;

/** Premier problème des plages d'un jour, ou '' (mêmes règles que la semaine type). */
export function dayError(ranges: HoursRange[]): string {
  const w = emptyWeek(); w[1] = ranges;
  return weekError(w).replace(/^Lundi : /, '');
}
export function addRange(ranges: HoursRange[], r: HoursRange): { ranges: HoursRange[]; error: string } {
  const e = rangeError(r); if (e) return { ranges, error: e };
  const next = [...ranges, r].sort(byStart);
  const err = dayError(next);
  return err ? { ranges, error: err.includes('chevauchent') ? 'Cette disponibilité chevauche une disponibilité existante' : err } : { ranges: next, error: '' };
}
export const removeRange = (ranges: HoursRange[], r: HoursRange) => ranges.filter(x => !sameRange(x, r));

/** Semaine type à partir des règles, et inversement. */
export function weekOf(rules: AgendaRule[]): Week {
  const w = emptyWeek();
  for (const r of rules) if (r.day_of_week in w) w[r.day_of_week].push({ start_time: r.start_time, end_time: r.end_time, mode: r.mode });
  for (const d of WEEK_ORDER) w[d].sort(byStart);
  return w;
}

/** Part d'une indisponibilité qui tombe un jour donné, en minutes depuis minuit (heure de Paris). */
export type DayBlock = { id: string; note: string | null; from: number; to: number };
type LocalTime = { date: string; time: string };
export function dayBlock(id: string, note: string | null, start: LocalTime, end: LocalTime, iso: string): DayBlock | null {
  if (start.date > iso || end.date < iso) return null;
  const from = start.date < iso ? 0 : toMin(start.time), to = end.date > iso ? 1440 : toMin(end.time);
  return to > from ? { id, note, from, to } : null;
}
export const isWholeDay = (b: DayBlock) => b.from === 0 && b.to === 1440;
/** Indisponibilités qui touchent la demi-heure commençant à l'heure donnée. */
export const blocksAt = (blocks: DayBlock[], time: string) => blocks.filter(b => b.from < toMin(time) + STEP && b.to > toMin(time));
export const blockLabel = (b: DayBlock) => isWholeDay(b) ? 'Journée entière' : `${toTime(b.from)} – ${toTime(b.to)}`;

/** Heures affichées dans la grille : 08:00–20:00 au minimum, élargies aux plages, rendez-vous et indisponibilités partielles visibles. */
export function gridTimes(plans: DayPlan[], bookingTimes: string[], blocks: DayBlock[] = []): string[] {
  let from = 8 * 60, to = 20 * 60;
  for (const p of plans) for (const r of p.ranges) { from = Math.min(from, toMin(r.start_time)); to = Math.max(to, endMin(r.end_time)); }
  for (const t of bookingTimes) { from = Math.min(from, toMin(t)); to = Math.max(to, toMin(t) + STEP); }
  for (const b of blocks) if (!isWholeDay(b)) { from = Math.min(from, b.from); to = Math.max(to, b.to); }
  from = Math.floor(from / STEP) * STEP; to = Math.min(1440, Math.ceil(to / STEP) * STEP);
  const out: string[] = [];
  for (let m = from; m < to; m += STEP) out.push(toTime(m));
  return out;
}

/** Fin proposée : +2 h pour une disponibilité (1 h pour une indisponibilité), sans dépasser la plage suivante ni minuit. */
export function suggestedEnd(ranges: HoursRange[], start: string, length = 120) {
  const s = toMin(start);
  const next = ranges.map(r => toMin(r.start_time)).filter(m => m > s).sort((a, b) => a - b)[0] ?? 1440;
  return toTime(Math.min(s + length, next, 1440));
}

export function rangeLabel(ranges: HoursRange[]) { return ranges.map(r => `${r.start_time}–${r.end_time}`).join(', '); }
