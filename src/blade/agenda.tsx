import { DurationInput } from './duration-input';
import { fmtDuration, splitDuration, totalMinutes } from './duration';
import { priceText } from './price-label';
// Agenda pro : le prestataire gère tout en cliquant sur la grille (disponibilités, indisponibilités, rendez-vous, fermetures).
// Lectures : blade_agenda_hours (ses horaires, ou ceux de LCS Barber pour le superadmin) et ses rendez-vous (RLS).
// Les RPC contrôlent les écritures. blade-booking recalcule les créneaux côté serveur.
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useProData, BladeButton, EmptyState, Modal, Section, Tabs } from './common';
import { ProviderPage, Status } from './provider';
import { useAsync } from './customization-data';
import { cancelProviderBooking, fmtPrice, notifyBlade, requestClientReview, statusLabel, type ProviderBundle, type SlotRequest } from './data';
import { RequestList } from './requests';
import { addUnavailability, removeUnavailability, useUnavailability } from './data';
import { bookingAtHome, parisClock, serviceDuration } from '../../supabase/functions/_shared/blade-booking-rules';
import { PendingBookingList } from './provider-payments';
import { fixedMode, normalizedEmail, pendingBookings } from './model';
import { LiveAdminBookings } from './live';
import { DAY_NAMES, MODE_LABELS, rulesFromWeek, type HoursMode, type HoursRange } from './hours-model';
import { editableBlock, replaceRange, addRange, blockLabel, blocksAt, dayBlock, dayPlan, endMin, DAY_TIMES, isoOf, normalizeHours, parseIso, rangeAt, rangeLabel, removeRange, sameRange, shift, suggestedEnd, toMin, visibleDates, weekOf, weekdayOf, type AgendaHours, type AgendaView, type DayBlock, type DayPlan } from './agenda-model';

const db = supabase as SupabaseClient;
const MISSING = 'L’agenda cliquable attend la mise à jour de la base. Réessaie un peu plus tard.';
async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.code === 'PGRST202' ? MISSING : error.message);
  return data as T;
}
type AgendaBooking = ProviderBundle['bookings'][number];
type AddTab = 'dispo' | 'indispo' | 'rdv';
const ADD_TABS: Record<AddTab, string> = { dispo: 'Disponibilité', indispo: 'Indisponibilité', rdv: 'Rendez-vous' };
type Popup =
  | { kind: 'add'; date: string; time: string; tab: AddTab }
  | { kind: 'blocked'; date: string; blocks: DayBlock[] }
  | { kind: 'open'; date: string; time: string; range: HoursRange }
  | { kind: 'booking'; booking: AgendaBooking };

const VIEWS: AgendaView[] = ['Jour', 'Semaine', 'Mois'];
const MODES: HoursMode[] = ['both', 'domicile', 'deplacement'];
function rangeModeLabel(mode: HoursMode, fixed: ReturnType<typeof fixedMode>) {
  if (fixed && mode !== 'both' && mode !== fixed) return 'Lieu non proposé actuellement';
  return MODE_LABELS[fixed ?? mode];
}
const dayLong = (iso: string) => parseIso(iso).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const dayShort = (iso: string) => parseIso(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' });
const weekdayPlural = (iso: string) => `tous les ${DAY_NAMES[weekdayOf(iso)].toLowerCase()}s`;
const hm = (t: string) => t.slice(0, 5);
const todayIso = () => isoOf(new Date());

export function Agenda() {
  return <ProviderPage title="Agenda">{data => <>
    <PendingSection bundle={data}/>
    <AgendaBody bundle={data}/>
    <Section title="30 prochains jours"><LiveAdminBookings days={30} title="Aucun rendez-vous à venir"/></Section>
  </>}</ProviderPage>;
}

function PendingSection({ bundle }: { bundle: ProviderBundle }) {
  const { requests, today, reload } = useProData();
  const [request, setRequest] = useState<SlotRequest | null>(null);
  const [message, setMessage] = useState('');
  const close = () => setRequest(null);
  const client = request && bundle.clients.find(c => !c.is_blacklisted && normalizedEmail(c.email) === normalizedEmail(request.client_email));
  const waiting = pendingBookings(bundle.bookings, today)
    .sort((a, b) => (a.appointment_date + a.appointment_time).localeCompare(b.appointment_date + b.appointment_time));
  const showRequests = requests && (!requests.data || requests.data.length > 0);
  return <Section title="À valider">
    <Status message={message}/>
    {showRequests && <><h3>Demandes de créneau</h3><RequestList requests={requests} onValidate={setRequest}
      onDecided={sent => { setMessage(sent ? 'Décision enregistrée et client prévenu.' : 'Décision enregistrée. Le client n’a pas été prévenu par e-mail.'); reload(); }}/></>}
    {request && <Modal title="Valider la demande" onClose={close}>
      <p className="blade-note">{dayLong(request.requested_date)}</p>
      {request.message && <p className="blade-note">{request.message}</p>}
      {request.client_reply && <p className="blade-note">Réponse du client — {request.client_reply}</p>}
      <BookingForm date={request.requested_date} time={hm(request.requested_time)} bundle={bundle}
        initial={{ name: request.client_name, email: request.client_email, home: request.mode === 'deplacement', clientId: client?.id }}
        onClose={close} onDone={m => { close(); setMessage(m); reload(); }}/>
    </Modal>}
    {waiting.length > 0 && <PendingBookingList waiting={waiting} reload={reload}/>}
    {!showRequests && !waiting.length && <EmptyState title="Aucun rendez-vous à valider" compact/>}
  </Section>;
}

function AgendaBody({ bundle }: { bundle: ProviderBundle }) {
  const { reload, modes } = useProData();
  const fixed = fixedMode(modes);
  const today = todayIso();
  const [view, setView] = useState<AgendaView>(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches ? 'Jour' : 'Semaine');
  const [anchor, setAnchor] = useState(today);
  const [tick, setTick] = useState(0);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [msg, setMsg] = useState<{ error?: string; message?: string }>({});
  const dates = useMemo(() => visibleDates(view, anchor), [view, anchor]);
  const from = dates[0], to = dates[dates.length - 1];
  const hours = useAsync(async () => normalizeHours(await rpc('blade_agenda_hours', { p_from: from, p_to: to })), [from, to, tick]);
  const bookings = useMemo(() => ({
    data: bundle.bookings
      .filter(b => b.appointment_date >= from && b.appointment_date <= to && (b.status === 'pending' || b.status === 'confirmed'))
      .sort((a, b) => a.appointment_time.localeCompare(b.appointment_time)),
  }), [bundle.bookings, from, to]);
  const h = hours.data;
  const unavailability = useUnavailability(tick);
  const plans = useMemo(() => Object.fromEntries(dates.map(d => [d, h ? dayPlan(h, d) : { source: 'week', ranges: [] } as DayPlan])), [dates, h]);
  const byDay = useMemo(() => { const m: Record<string, AgendaBooking[]> = {}; for (const b of bookings.data ?? []) (m[b.appointment_date] ??= []).push(b); return m; }, [bookings.data]);
  const blocks = useMemo(() => {
    const local = (unavailability.data ?? []).map(u => ({ id: u.id, note: u.note, start: parisClock(new Date(u.starts_at)), end: parisClock(new Date(u.ends_at)) }));
    return Object.fromEntries(dates.map(d => [d, local.flatMap(u => dayBlock(u.id, u.note, u.start, u.end, d) ?? [])]));
  }, [dates, unavailability.data]);
  const done = (message: string, date?: string) => { if (date) setAnchor(date); setMsg({ message }); setPopup(null); setTick(t => t + 1); reload(); };
  const label = view === 'Mois' ? parseIso(anchor).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })
    : view === 'Semaine' ? `${parseIso(from).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} – ${parseIso(to).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`
    : dayLong(anchor);

  const closeDay = async (date: string) => {
    const n = byDay[date]?.length ?? 0;
    if (!confirm(`Fermer toute la journée du ${dayLong(date)} ?${n ? ` Les ${n} rendez-vous déjà pris restent prévus.` : ''}`)) return;
    try { await rpc('blade_agenda_set_day', { p_date: date, p_ranges: [] }); done(`Journée du ${dayLong(date)} fermée.`); }
    catch (e) { setMsg({ error: (e as Error).message }); }
  };
  const reopenDay = async (date: string) => {
    try { await rpc('blade_agenda_set_day', { p_date: date, p_ranges: null }); done(`Le ${dayLong(date)} reprend les horaires de la semaine type.`); }
    catch (e) { setMsg({ error: (e as Error).message }); }
  };
  const dayActions = (date: string) => {
    if (date < today) return null;
    const p = plans[date];
    return <span className="blade-pa-dayactions">
      {p.source !== 'closed' && (p.ranges.length > 0 || (byDay[date]?.length ?? 0) > 0) && <button type="button" onClick={() => closeDay(date)} aria-label={`Fermer toute la journée du ${dayLong(date)}`}>Fermer la journée</button>}
      {p.source !== 'week' && <button type="button" onClick={() => reopenDay(date)} aria-label={`Rétablir la semaine type le ${dayLong(date)}`}>{p.source === 'closed' ? 'Rouvrir' : 'Semaine type'}</button>}
    </span>;
  };

  return <>
    <p className="blade-lead">Choisis une heure dans le calendrier pour te mettre disponible ou indisponible, ou pour ajouter un rendez-vous. Clique sur une plage ou un rendez-vous pour le modifier.</p>
    <div className="blade-toolbar blade-pa-toolbar">
      <Tabs options={VIEWS} value={view} onChange={v => setView(v as AgendaView)}/>
      <div className="blade-pa-nav">
        <BladeButton aria-label="Période précédente" onClick={() => setAnchor(a => shift(view, a, -1))}><ArrowLeft size={18}/></BladeButton>
        <strong aria-live="polite">{label}</strong>
        <BladeButton aria-label="Période suivante" onClick={() => setAnchor(a => shift(view, a, 1))}><ArrowRight size={18}/></BladeButton>
        <BladeButton onClick={() => setAnchor(today)}>Aujourd’hui</BladeButton>
      </div>
    </div>
    <ul className="blade-pa-legend" aria-label="Légende">
      <li><i className="blade-pa-swatch open"/>Disponible · {fixed ? MODE_LABELS[fixed] : 'Tes clients peuvent réserver'}</li>
      <li><i className="blade-pa-swatch blocked"/>Indisponible</li>
      <li><i className="blade-pa-swatch booked"/>Rendez-vous confirmé</li>
      <li><i className="blade-pa-swatch pending"/>En attente d’acompte</li>
    </ul>
    <Status error={msg.error ?? hours.error} message={msg.message}/>
    {unavailability.error && <p role="alert" className="blade-error">Tes indisponibilités ne s’affichent pas. <BladeButton onClick={() => setTick(t => t + 1)}>Réessayer</BladeButton></p>}
    {hours.loading && !h ? <p role="status">Chargement…</p> : !h ? null
      : view === 'Mois' ? <MonthGrid dates={dates} anchor={anchor} today={today} plans={plans} byDay={byDay} blocks={blocks} onPick={d => { setAnchor(d); setView('Jour'); }}/>
      : <TimeGrid dates={dates} today={today} plans={plans} byDay={byDay} blocks={blocks} dayActions={dayActions} onCell={(date, time) => {
          const range = rangeAt(plans[date].ranges, time), blocked = blocksAt(blocks[date], time);
          setMsg({}); setPopup(blocked.length ? { kind: 'blocked', date, blocks: blocked } : range ? { kind: 'open', date, time, range } : { kind: 'add', date, time, tab: 'dispo' });
        }} onBooking={b => { setMsg({}); setPopup({ kind: 'booking', booking: b }); }}/>}
    {popup?.kind === 'add' && h && <AddPopup key={`${popup.date}-${popup.time}-${popup.tab}`} popup={popup} hours={h} plan={plans[popup.date]} bundle={bundle} onClose={() => setPopup(null)} onDone={done}/>}
    {popup?.kind === 'open' && h && <OpenPopup popup={popup} hours={h} plan={plans[popup.date]} onClose={() => setPopup(null)} onDone={done} onAdd={tab => setPopup({ kind: 'add', date: popup.date, time: popup.time, tab })}/>}
    {popup?.kind === 'blocked' && <BlockedPopup originals={unavailability.data ?? []} popup={popup} onClose={() => setPopup(null)} onDone={done}/>}
    {popup?.kind === 'booking' && <BookingPopup bundle={bundle} booking={popup.booking} onClose={() => setPopup(null)} onDone={done}/>}
  </>;
}

function TimeGrid({ dates, today, plans, byDay, blocks, dayActions, onCell, onBooking }: { dates: string[]; today: string; plans: Record<string, DayPlan>; byDay: Record<string, AgendaBooking[]>; blocks: Record<string, DayBlock[]>; dayActions: (d: string) => ReactNode; onCell: (date: string, time: string) => void; onBooking: (b: AgendaBooking) => void }) {
  const fixed = fixedMode(useProData().modes);
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
  return <div className="blade-pa-scroll"><div className={`blade-pa-grid ${dates.length === 1 ? 'blade-pa-one' : ''}`} style={{ '--blade-pa-cols': dates.length } as CSSProperties} role="grid" aria-label="Agenda">
    <div className="blade-pa-corner" role="presentation"/>
    {dates.map(d => <div key={d} role="columnheader" className={`blade-pa-head ${d === today ? 'blade-today' : ''}`}>
      <strong>{dates.length === 1 ? dayLong(d) : dayShort(d)}</strong>
      <small>{plans[d].source === 'closed' ? <span className="blade-pa-closed">Fermé</span> : plans[d].source === 'day' ? 'Horaires spéciaux' : plans[d].ranges.length ? 'Semaine type' : 'Aucune disponibilité'}</small>
      {dayActions(d)}
    </div>)}
    {DAY_TIMES.map(t => <div key={t} className="blade-pa-row" role="row">
      <span className="blade-pa-time" role="rowheader">{t.endsWith(':00') ? t : ''}</span>
      {dates.map(d => {
        const past = d < today || (d === today && toMin(t) + 30 <= nowMin);
        const open = rangeAt(plans[d].ranges, t);
        const here = (byDay[d] ?? []).filter(b => hm(b.appointment_time) === t);
        const blocked = blocksAt(blocks[d], t);
        // Le libellé n'apparaît que sur la première case visible de chaque indisponibilité.
        const starting = blocked.find(b => t === DAY_TIMES[0] || b.from >= toMin(t));
        const state = here.length ? 'réservé' : blocked.length ? 'indisponible' : open ? `disponible, ${rangeModeLabel(open.mode, fixed).toLowerCase()}` : 'sans disponibilité';
        return <div key={d} role="gridcell" className={`blade-pa-cell ${blocked.length ? 'blocked' : open ? 'open' : ''} ${past ? 'past' : ''}`}>
          {!past && <button type="button" className="blade-pa-hit" onClick={() => onCell(d, t)} aria-label={`${dayLong(d)}, ${t}, ${state}`}/>}
          {starting && !here.length && <span className="blade-pa-block-label" aria-hidden="true">{starting.note || 'Indisponible'}</span>}
          {here.map((b, i) => <button type="button" key={b.id} className={`blade-pa-booking ${b.status === 'pending' ? 'pending' : ''}`} style={i ? { top: `${i * 6}px` } : undefined} onClick={() => onBooking(b)} aria-label={`Rendez-vous ${t}, ${b.client_name}, ${b.services?.name ?? ''}, ${statusLabel[b.status] ?? b.status}`}>
            {t} {b.client_name}{b.services?.name ? ` · ${b.services.name}` : ''}
          </button>)}
        </div>;
      })}
    </div>)}
    <span className="blade-pa-time" aria-hidden="true">00:00</span>
  </div></div>;
}

function MonthGrid({ dates, anchor, today, plans, byDay, blocks, onPick }: { dates: string[]; anchor: string; today: string; plans: Record<string, DayPlan>; byDay: Record<string, AgendaBooking[]>; blocks: Record<string, DayBlock[]>; onPick: (d: string) => void }) {
  const month = anchor.slice(0, 7);
  return <div className="blade-pa-month">
    {['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map(d => <span key={d} className="blade-pa-month-head">{d}</span>)}
    {dates.map(d => {
      const p = plans[d]; const n = byDay[d]?.length ?? 0;
      const off = blocks[d].map(blockLabel).join(', ');
      const summary = p.source === 'closed' ? 'Fermé' : p.ranges.length ? rangeLabel(p.ranges) : 'Aucune disponibilité';
      return <button type="button" key={d} onClick={() => onPick(d)} className={`blade-pa-month-day ${d.slice(0, 7) !== month ? 'other' : ''} ${d === today ? 'blade-today' : ''} ${p.ranges.length ? 'open' : ''}`} aria-label={`${dayLong(d)} : ${summary}${off ? `, indisponible ${off}` : ''}${n ? `, ${n} rendez-vous` : ''}. Ouvrir la journée`}>
        <strong>{parseIso(d).getDate()}</strong>
        <small className={p.source === 'closed' ? 'blade-pa-closed' : ''}>{p.source === 'closed' ? 'Fermé' : p.ranges.length ? rangeLabel(p.ranges) : '—'}</small>
        {off && <small className="blade-pa-closed">Indispo : {off}</small>}
        {n > 0 && <em>{n} rdv</em>}
      </button>;
    })}
  </div>;
}

function ModeSelect({ value, onChange }: { value: HoursMode; onChange: (m: HoursMode) => void }) {
  return <label className="blade-field"><span>Lieu</span><select value={value} onChange={e => onChange(e.target.value as HoursMode)}>{MODES.map(m => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}</select></label>;
}

function AddPopup({ popup, hours, plan, bundle, onClose, onDone }: { popup: Extract<Popup, { kind: 'add' }>; hours: AgendaHours; plan: DayPlan; bundle: ProviderBundle; onClose: () => void; onDone: (m: string) => void }) {
  const [tab, setTab] = useState(popup.tab);
  // Déjà ouvert à cette heure : il n'y a pas de disponibilité à ajouter.
  const tabs = (Object.keys(ADD_TABS) as AddTab[]).filter(t => t !== 'dispo' || !rangeAt(plan.ranges, popup.time));
  return <Modal title={`${dayLong(popup.date)} · ${popup.time}`} onClose={onClose}>
    <Tabs options={tabs.map(t => ADD_TABS[t])} value={ADD_TABS[tab]} onChange={v => setTab(tabs.find(t => ADD_TABS[t] === v) ?? tab)}/>
    {tab === 'dispo' ? <DispoForm date={popup.date} time={popup.time} hours={hours} plan={plan} onClose={onClose} onDone={onDone}/>
      : tab === 'indispo' ? <IndispoForm date={popup.date} time={popup.time} onClose={onClose} onDone={onDone}/>
      : <BookingForm date={popup.date} time={popup.time} bundle={bundle} onClose={onClose} onDone={onDone}/>}
  </Modal>;
}

type BlockDraft = { id: string; date: string; start: string; end: string; note: string };
function IndispoForm({ date: initialDate, time, edit, onClose, onDone }: { date: string; time: string; edit?: BlockDraft; onClose: () => void; onDone: (m: string) => void }) {
  const [date, setDate] = useState(initialDate);
  const [start, setStart] = useState(time);
  const [end, setEnd] = useState(() => edit?.end ?? suggestedEnd([], time, 60));
  const [whole, setWhole] = useState(time === '00:00' && edit?.end === '00:00');
  const [note, setNote] = useState(edit?.note ?? '');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const save = async () => {
    if (!date) { setError('Choisis une date'); return; }
    if (!whole && (!start || !end || endMin(end) <= toMin(start))) { setError('L’heure de fin doit être après l’heure de début'); return; }
    setBusy(true); setError('');
    try {
      if (edit) await rpc('blade_update_unavailability', { p_id: edit.id, p_date: date, p_start: whole ? null : start, p_end: whole ? null : end, p_note: note });
      else await addUnavailability(date, whole ? null : start, whole ? null : end, note);
      onDone(`Indisponible le ${dayLong(date)}, ${whole ? 'toute la journée' : `de ${start} à ${end}`}.`);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <div className="blade-local-form">
    {edit && <label className="blade-field"><span>Date</span><input type="date" value={date} onChange={e => setDate(e.target.value)}/></label>}
    <label className="blade-pa-check"><input type="checkbox" checked={whole} onChange={e => setWhole(e.target.checked)}/> Toute la journée</label>
    {!whole && <div className="blade-pa-pair">
      <label className="blade-field"><span>Début</span><input type="time" step={1800} value={start} onChange={e => setStart(e.target.value)}/></label>
      <label className="blade-field"><span>Fin</span><input type="time" step={1800} value={end} onChange={e => setEnd(e.target.value)}/></label>
    </div>}
    <label className="blade-field"><span>Note privée (facultative)</span><input value={note} onChange={e => setNote(e.target.value)} maxLength={200} autoComplete="off"/></label>
    <p className="blade-note">Tes clients ne pourront pas réserver sur cette plage. Les rendez-vous déjà pris restent prévus.</p>
    <Status error={error}/>
    <div className="blade-inline"><BladeButton onClick={onClose}>Fermer</BladeButton><BladeButton variant="default" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : edit ? 'Enregistrer' : 'Me rendre indisponible'}</BladeButton></div>
  </div>;
}

function BlockedPopup({ popup, originals, onClose, onDone }: { originals: import('./data').Unavailability[]; popup: Extract<Popup, { kind: 'blocked' }>; onClose: () => void; onDone: (m: string) => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [edit, setEdit] = useState<BlockDraft | null>(null);
  const drafts = new Map<string, BlockDraft>();
  for (const u of originals) {
    const start = parisClock(new Date(u.starts_at)), end = parisClock(new Date(u.ends_at));
    if (editableBlock(start, end) && (start.date === end.date || new Date(u.ends_at).getTime() % 60000 === 0)) drafts.set(u.id, { id: u.id, date: start.date, start: start.time, end: end.time, note: u.note ?? '' });
  }
  const remove = async (b: DayBlock) => {
    setBusy(true); setError('');
    try { await removeUnavailability(b.id); onDone(`Indisponibilité retirée le ${dayLong(popup.date)} (${blockLabel(b).toLowerCase()}).`); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  if (edit) return <Modal title="Modifier l’indisponibilité" onClose={onClose}>
    <IndispoForm date={edit.date} time={edit.start} edit={edit} onClose={onClose} onDone={onDone}/>
  </Modal>;
  return <Modal title={`Indisponible · ${dayLong(popup.date)}`} onClose={onClose}>
    {popup.blocks.map(b => <div key={b.id}>
      <p className="blade-lead">{blockLabel(b)}{b.note ? ` · ${b.note}` : ''}</p>
      <div className="blade-inline">
        {drafts.has(b.id) && <BladeButton disabled={busy} onClick={() => setEdit(drafts.get(b.id)!)}>Modifier</BladeButton>}
        <BladeButton className="blade-pa-danger" disabled={busy} onClick={() => remove(b)}>Retirer cette indisponibilité</BladeButton></div>
    </div>)}
    <p className="blade-note">Une fois retirée, tes disponibilités habituelles s’appliquent de nouveau sur cette plage.</p>
    <Status error={error}/>
    <div className="blade-inline"><BladeButton onClick={onClose}>Fermer</BladeButton></div>
  </Modal>;
}

function DispoForm({ date, time, hours, plan, edit, onClose, onDone }: { edit?: { range: HoursRange; weekly: boolean }; date: string; time: string; hours: AgendaHours; plan: DayPlan; onClose: () => void; onDone: (m: string) => void }) {
  const fixed = fixedMode(useProData().modes);
  const [draft, setRange] = useState<HoursRange>(edit?.range ?? { start_time: time, end_time: suggestedEnd(plan.ranges, time), mode: plan.ranges[plan.ranges.length - 1]?.mode ?? 'both' });
  const range = fixed ? { ...draft, mode: fixed } : draft;
  const [repeat, setWeekly] = useState(false);
  const weekly = edit?.weekly ?? repeat;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try {
      const current = edit ? normalizeHours(await rpc('blade_agenda_hours', { p_from: date, p_to: date })) : hours;
      const latest = dayPlan(current, date);
      if (edit && plan.source === 'week' && !weekOf(current.rules)[weekdayOf(date)].some(r => sameRange(r, edit.range))) {
        throw new Error('Cette disponibilité n’existe plus dans ta semaine type. Recharge ton agenda.');
      }
      if (edit && !weekly && latest.source !== plan.source) throw new Error('Les horaires de ce jour ont changé. Recharge ton agenda.');
      const day = edit ? replaceRange(latest.ranges, edit.range, range) : addRange(plan.ranges, range);
      if (day.error && (!weekly || !edit)) throw new Error(day.error);
      if (weekly) {
        const week = weekOf(current.rules); const wd = weekdayOf(date);
        const next = edit ? replaceRange(week[wd], edit.range, range) : addRange(week[wd], range);
        if (next.error) throw new Error(`Semaine type : ${next.error}`);
        await rpc('blade_agenda_save_week', { p_rules: rulesFromWeek({ ...week, [wd]: next.ranges }) });
        // Ce jour-là a des horaires spéciaux ou est fermé : on y ajoute aussi la plage, pour qu'elle apparaisse.
        if (!edit && plan.source !== 'week') await rpc('blade_agenda_set_day', { p_date: date, p_ranges: day.ranges });
      } else {
        await rpc('blade_agenda_set_day', { p_date: date, p_ranges: day.ranges });
      }
      onDone(`Disponibilité ${edit ? 'modifiée' : 'ajoutée'} ${weekly ? weekdayPlural(date) : `le ${dayLong(date)}`}, de ${range.start_time} à ${range.end_time}.`);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <div className="blade-local-form">
    <div className="blade-pa-pair">
      <label className="blade-field"><span>Début</span><input type="time" step={1800} value={range.start_time} onChange={e => setRange(r => ({ ...r, start_time: e.target.value }))}/></label>
      <label className="blade-field"><span>Fin</span><input type="time" step={1800} value={range.end_time} onChange={e => setRange(r => ({ ...r, end_time: e.target.value }))}/></label>
    </div>
    {!fixed && <ModeSelect value={range.mode} onChange={mode => setRange(r => ({ ...r, mode }))}/>}
    {!edit && <label className="blade-pa-check"><input type="checkbox" checked={weekly} onChange={e => setWeekly(e.target.checked)}/> Répéter {weekdayPlural(date)}</label>}
    <Status error={error}/>
    <div className="blade-inline"><BladeButton onClick={onClose}>Fermer</BladeButton><BladeButton variant="default" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : edit ? 'Enregistrer' : 'Ajouter la disponibilité'}</BladeButton></div>
  </div>;
}

const NEW_CLIENT = '__new__';
function BookingForm({ date: initialDate, time, bundle, initial, edit, onClose, onDone }: {
  date: string; time: string; bundle: ProviderBundle; onClose: () => void; onDone: (m: string, date?: string) => void;
  edit?: AgendaBooking;
  initial?: { name?: string; email?: string; home?: boolean; clientId?: string };
}) {
  const [date, setDate] = useState(initialDate);
  const services = bundle.services.filter(s => s.is_active || s.id === edit?.service_id);
  const current = services.find(s => s.id === edit?.service_id);
  const [fields, setDuration] = useState(splitDuration(edit?.blade_duration_minutes ?? (current ? serviceDuration(current, initial?.home ? 'deplacement' : 'domicile') : 30)));
  const duration = totalMinutes(fields);
  const [price, setPrice] = useState(String(edit?.total_price ?? 0));
  const clients = useMemo(() => [...bundle.clients].filter(c => !c.is_blacklisted).sort((a, b) => a.name.localeCompare(b.name, 'fr')), [bundle.clients]);
  const [serviceId, setServiceId] = useState(edit?.service_id ?? services[0]?.id ?? '');
  const [at, setAt] = useState(time);
  const client = clients.find(c => c.id === initial?.clientId);
  const [clientId, setClientId] = useState(client?.id ?? NEW_CLIENT);
  const [name, setName] = useState(edit?.client_name ?? initial?.name ?? client?.name ?? '');
  const [phone, setPhone] = useState(edit?.client_phone ?? client?.phone ?? '');
  const [email, setEmail] = useState(edit?.client_email ?? initial?.email ?? client?.email ?? '');
  const { modes } = useProData();
  const fixed = edit ? null : fixedMode(modes);
  const [homeChoice, setHome] = useState(initial?.home ?? false);
  const home = fixed ? fixed === 'deplacement' : homeChoice;
  const [address, setAddress] = useState(edit ? (initial?.home ? edit.client_address ?? '' : '') : client?.address ?? '');
  function selectService(id: string) {
    setServiceId(id);
    const service = services.find(s => s.id === id);
    if (edit && service) {
      setDuration(splitDuration(serviceDuration(service, home ? 'deplacement' : 'domicile')));
      setPrice(String(service.price));
    }
  }
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  function selectClient(id: string) {
    setClientId(id);
    const c = clients.find(x => x.id === id);
    if (c) { setName(c.name); setPhone(c.phone ?? ''); setEmail(c.email); setAddress(c.address ?? ''); }
  }
  if (!services.length) return <EmptyState compact icon="scissors" title="Aucune prestation active" description="Ajoute d’abord une prestation dans Prestations."/>;
  const save = async () => {
    if (edit) {
      if (!date || !at || (at !== time && toMin(at) % 30)) return setError('Choisis une date et une heure à la demi-heure');
      if (!Number.isInteger(Number(duration)) || +duration < 5 || +duration > 600) return setError('Indique une durée entre 5 min et 10 h.');
      if (!price || +price < 0 || +price > 10000) return setError('Indique un prix de 0 à 10 000 €');
      if (home && address !== edit.client_address && address.trim().length < 5) return setError('Indique l’adresse du rendez-vous à domicile');
      setBusy(true); setError('');
      try {
        const change = await rpc<{ change_id: string | null; notify: boolean }>('blade_pro_update_booking', {
          p_booking: edit.id, p_service: serviceId, p_date: date, p_time: at === time ? edit.appointment_time : at,
          p_duration: Number(duration), p_price: Number(price), p_name: name, p_phone: phone,
          p_address: home ? address : initial?.home ? null : edit.client_address,
        });
        if (!change.change_id) return onDone('Aucune modification.');
        const sent = change.notify && await notifyBlade({ event: 'booking_updated', change_id: change.change_id }).catch(() => false);
        onDone(sent ? 'Rendez-vous modifié. E-mail envoyé au client.' : 'Rendez-vous modifié. Aucun e-mail envoyé au client.', date !== initialDate ? date : undefined);
      } catch (e) { setError((e as Error).message); setBusy(false); }
      return;
    }
    if (name.trim().length < 2) { setError('Indique le nom du client'); return; }
    if (phone.trim().length < 6) { setError('Indique le téléphone du client'); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setError('Indique un email valide : le client y reçoit la confirmation'); return; }
    if (home && address.trim().length < 5) { setError('Indique l’adresse du rendez-vous à domicile'); return; }
    if (toMin(at) % 30) { setError('Choisis une heure à la demi-heure'); return; }
    setBusy(true); setError('');
    try {
      const id = await rpc<string>('blade_pro_create_booking', { p_service: serviceId, p_date: date, p_time: at, p_name: name.trim(), p_phone: phone.trim(), p_email: email.trim().toLowerCase(), p_address: home ? address.trim() : null, p_notes: null });
      const sent = await notifyBlade({ event: 'booking_confirmed', booking_id: id });
      onDone(`Rendez-vous créé le ${dayLong(date)} à ${at} pour ${name.trim()}.${sent ? ' Le client a reçu la confirmation par email.' : ''}`);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <div className="blade-local-form">
    <label className="blade-field"><span>Prestation</span><select value={serviceId} onChange={e => selectService(e.target.value)}>{services.map(s => <option key={s.id} value={s.id}>{s.name} · {fmtDuration(serviceDuration(s, home ? 'deplacement' : 'domicile'))} · {priceText(s)}</option>)}</select></label>
    {edit && <>
      <div className="blade-pa-pair">
        <DurationInput label="Durée" value={fields} onChange={setDuration}/>
        <label className="blade-field"><span>Prix total (€)</span><input type="number" min={0} max={10000} step="0.01" value={price} onChange={e => setPrice(e.target.value)}/></label>
      </div>
      <label className="blade-field"><span>Date</span><input type="date" value={date} onChange={e => setDate(e.target.value)}/></label>
    </>}
    <label className="blade-field"><span>Heure</span><input type="time" step={1800} value={at} onChange={e => setAt(e.target.value)}/></label>
    {!edit && <label className="blade-field"><span>Client</span><select value={clientId} onChange={e => selectClient(e.target.value)}><option value={NEW_CLIENT}>Nouveau client</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
    <div className="blade-pa-pair">
      <label className="blade-field"><span>Nom</span><input value={name} onChange={e => setName(e.target.value)} autoComplete="off" maxLength={80}/></label>
      <label className="blade-field"><span>Téléphone</span><input type="tel" value={phone} onChange={e => setPhone(e.target.value)} autoComplete="off" maxLength={30}/></label>
    </div>
    {edit ? <p className="blade-note">E-mail du client · {email}</p> : <label className="blade-field"><span>Email (le client y reçoit la confirmation)</span><input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="off" maxLength={254}/></label>}
    {!fixed && <label className="blade-field"><span>Lieu</span><select value={home ? 'home' : 'here'} onChange={e => setHome(e.target.value === 'home')}><option value="here">Sur place</option><option value="home">À domicile</option></select></label>}
    {home && <label className="blade-field"><span>Adresse du client</span><input value={address} onChange={e => setAddress(e.target.value)} maxLength={300}/></label>}
    {edit ? <p className="blade-note">Le client sera prévenu par e-mail si tes e-mails automatiques sont activés.</p> : <p className="blade-note">Le rendez-vous est confirmé tout de suite, au prix de la prestation{home ? ', sans frais de déplacement' : ''}.</p>}
    <Status error={error}/>
    <div className="blade-inline"><BladeButton onClick={onClose}>Fermer</BladeButton><BladeButton variant="default" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : edit ? 'Enregistrer' : 'Créer le rendez-vous'}</BladeButton></div>
  </div>;
}

function OpenPopup({ popup, hours, plan, onClose, onDone, onAdd }: { popup: Extract<Popup, { kind: 'open' }>; hours: AgendaHours; plan: DayPlan; onClose: () => void; onDone: (m: string) => void; onAdd: (tab: AddTab) => void }) {
  const fixed = fixedMode(useProData().modes);
  const { date, time, range } = popup;
  const [editing, setEditing] = useState(false);
  const recurring = plan.source === 'week';
  const [scope, setScope] = useState<'day' | 'week'>('day');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const remove = async () => {
    setBusy(true); setError('');
    try {
      if (scope === 'week' && recurring) {
        const week = weekOf(hours.rules); const wd = weekdayOf(date);
        await rpc('blade_agenda_save_week', { p_rules: rulesFromWeek({ ...week, [wd]: week[wd].filter(r => !sameRange(r, range)) }) });
        onDone(`Disponibilité ${range.start_time}–${range.end_time} retirée ${weekdayPlural(date)}.`);
      } else {
        await rpc('blade_agenda_set_day', { p_date: date, p_ranges: removeRange(plan.ranges, range) });
        onDone(`Disponibilité ${range.start_time}–${range.end_time} retirée le ${dayLong(date)}.`);
      }
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <Modal title={`Disponibilité · ${dayLong(date)}`} onClose={onClose}>
    <p className="blade-lead">{range.start_time} – {range.end_time} · {rangeModeLabel(range.mode, fixed)}{recurring ? ` · se répète ${weekdayPlural(date)}` : ' · ce jour seulement'}</p>
    {!editing && <div className="blade-inline"><BladeButton variant="default" onClick={() => onAdd('indispo')}>Me rendre indisponible à {time}</BladeButton><BladeButton onClick={() => onAdd('rdv')}>Ajouter un rendez-vous à {time}</BladeButton></div>}
    <fieldset className="blade-pa-scope">
      <legend>{editing ? 'Modifier cette disponibilité' : 'Modifier ou retirer cette disponibilité'}</legend>
      {recurring && <>
        <label><input type="radio" name="scope" checked={scope === 'day'} onChange={() => setScope('day')}/> Le {dayLong(date)} seulement</label>
        <label><input type="radio" name="scope" checked={scope === 'week'} onChange={() => setScope('week')}/> {weekdayPlural(date).replace(/^t/, 'T')}</label>
      </>}
      <p className="blade-note">Les rendez-vous déjà pris sur cette plage restent prévus.</p>
    </fieldset>
    {editing ? <DispoForm date={date} time={time} plan={plan} hours={hours} edit={{ range, weekly: recurring && scope === 'week' }} onClose={onClose} onDone={onDone}/> : <>
      <Status error={error}/>
      <div className="blade-inline">
        <BladeButton onClick={onClose}>Fermer</BladeButton>
        <BladeButton disabled={busy} onClick={() => setEditing(true)}>Modifier</BladeButton>
        <BladeButton className="blade-pa-danger" disabled={busy} onClick={remove}>{busy ? 'Retrait…' : 'Retirer'}</BladeButton>
      </div>
    </>}
  </Modal>;
}

function BookingPopup({ booking: b, bundle, onClose, onDone }: { booking: AgendaBooking; bundle: ProviderBundle; onClose: () => void; onDone: (m: string, date?: string) => void }) {
  const [editing, setEditing] = useState(false);
  const salon = useAsync(async () => b.client_address
    ? rpc<string | null>('blade_my_salon_address', { p_provider: bundle.provider_id }) : null, [bundle.provider_id, b.client_address]);
  const home = bookingAtHome(b.client_address, salon.data);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const todayParis = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const canAskReview = ['confirmed', 'completed'].includes(b.status) && b.appointment_date <= todayParis && !!b.client_email;
  const askReview = async () => {
    setBusy(true); setError('');
    const r = await requestClientReview(b.id);
    setBusy(false);
    setReviewNote(r === 'sent' ? `Demande d’avis envoyée à ${b.client_name}.` : r === 'already' ? `Une demande d’avis a déjà été envoyée pour ce rendez-vous.` : r === 'optout' ? `${b.client_name} ne souhaite plus recevoir tes emails.` : r === 'not_past' ? 'Tu peux demander un avis une fois le rendez-vous terminé, pendant 30 jours.' : r === 'disabled' ? 'Tes emails automatiques sont désactivés : la demande n’est pas partie.' : 'La demande d’avis n’a pas pu partir. Réessaie plus tard.');
  };
  const cancel = async () => {
    setBusy(true); setError('');
    try { const sent = await cancelProviderBooking(b.id); onDone(`Rendez-vous de ${b.client_name} annulé.${sent ? ' Le client a été prévenu par email.' : ''}`); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const service = bundle.services.find(s => s.id === b.service_id);
  const duration = b.blade_duration_minutes ?? (service && serviceDuration(service, home ? 'deplacement' : 'domicile'));
  if (editing) return <Modal title="Modifier le rendez-vous" onClose={onClose}>
    <BookingForm date={b.appointment_date} time={hm(b.appointment_time)} bundle={bundle} edit={b} initial={{ home }} onClose={onClose} onDone={onDone}/>
  </Modal>;
  return <Modal title={`Rendez-vous · ${dayLong(b.appointment_date)} · ${hm(b.appointment_time)}`} onClose={onClose}>
    <dl className="blade-pa-details">
      <dt>Statut</dt><dd>{statusLabel[b.status] ?? b.status}{b.status === 'pending' && !b.deposit_paid ? ' (acompte attendu)' : ''}</dd>
      <dt>Client</dt><dd>{b.client_name}</dd>
      <dt>Prestation</dt><dd>{b.services?.name ?? '—'}{duration ? ` · ${fmtDuration(duration)}` : ''} · {fmtPrice(b.total_price)}</dd>
      <dt>Lieu</dt><dd>{salon.loading || salon.error ? b.client_address : home ? `À domicile · ${b.client_address}` : 'Sur place'}</dd>
      <dt>Téléphone</dt><dd><a href={`tel:${b.client_phone.replace(/[^\d+]/g, '')}`}>{b.client_phone}</a></dd>
      <dt>Email</dt><dd>{b.client_email}</dd>
      {b.notes && <><dt>Notes</dt><dd className="blade-pa-notes">{b.notes}</dd></>}
    </dl>
    <Status error={error || salon.error}/>
    {reviewNote && <p className="blade-note" role="status">{reviewNote}</p>}
    {canAskReview && !confirming && <div className="blade-inline"><BladeButton disabled={busy} onClick={() => { void askReview(); }}>{busy ? 'Envoi…' : 'Demander un avis'}</BladeButton></div>}
    {confirming
      ? <div className="blade-inline"><span>Annuler ce rendez-vous ? Le client sera prévenu si tes emails automatiques sont activés.</span><BladeButton onClick={() => setConfirming(false)} disabled={busy}>Garder</BladeButton><BladeButton className="blade-pa-danger" disabled={busy} onClick={cancel}>{busy ? 'Annulation…' : 'Confirmer l’annulation'}</BladeButton></div>
      : <div className="blade-inline"><BladeButton onClick={onClose}>Fermer</BladeButton>
        {['pending', 'confirmed'].includes(b.status) && <BladeButton disabled={busy || salon.loading || !!salon.error} onClick={() => setEditing(true)}>Modifier</BladeButton>}
        <BladeButton className="blade-pa-danger" onClick={() => setConfirming(true)}>Annuler le rendez-vous</BladeButton></div>}
  </Modal>;
}
