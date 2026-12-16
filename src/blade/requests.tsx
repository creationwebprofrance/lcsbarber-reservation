import { useId, useState, type FormEvent } from 'react';
import { addDaysIso, parisClock, requestDays, weekday, type Mode } from '../../supabase/functions/_shared/blade-booking-rules';
import { Link, useParams } from 'react-router-dom';
import { BladeButton, EmptyState, Icon, Modal, PageHeading, Section } from './common';
import { completeSlotRequest, decideSlotRequest, useRequestCalendar, fmtDate, submitSlotRequest, useMySlotRequest, useSlotRequests, useSession, type SlotAction, type SlotRequest } from './data';
import { SLOT_REQUESTS_ACTIVE, slotRequestSchema } from './request-model';

export function RequestSlot({ mode, modes }: { mode: Mode; modes: readonly Mode[] }) {
  const [open, setOpen] = useState(false);
  if (!modes.includes(mode)) return null;
  return <><BladeButton variant="default" onClick={() => setOpen(true)}><Icon name="calendar"/>Demander un créneau</BladeButton>{open && <Modal title="Demander un créneau" onClose={() => setOpen(false)}><RequestForm key={mode} mode={mode}/></Modal>}</>;
}

function RequestForm({ mode }: { mode: Mode }) {
  const { session, email } = useSession(); const id = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [result, setResult] = useState<{ email_sent: boolean } | null>(null);
  const now = new Date();
  const today = parisClock(now).date;
  const monday = addDaysIso(today, -((weekday(today) + 6) % 7));
  const [week, setWeek] = useState(monday);
  const [date, setDate] = useState(''), [time, setTime] = useState('');
  const [refresh, setRefresh] = useState(0);
  const calendar = useRequestCalendar(week, addDaysIso(week, 6), refresh);
  const legacy = calendar.data === 'legacy';
  const days = calendar.data && calendar.data !== 'legacy' && !calendar.loading
    ? requestDays(calendar.data, mode, now) : [];
  const selected = days.find(d => d.date === date && !d.disabled);
  const ready = legacy || selected?.slots.some(s => s.time === time && !s.disabled);
  function moveWeek(delta: number) {
    setWeek(addDaysIso(week, delta)); setDate(''); setTime(''); setError('');
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || !ready || !SLOT_REQUESTS_ACTIVE || !session) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const parsed = slotRequestSchema.safeParse({ ...fields, mode, request_id: requestId });
    if (!parsed.success) { setError('Vérifie ton nom, ton e-mail, la date et l’heure.'); return; }
    if (parsed.data.requested_date < today) { setError('Choisis une date à partir d’aujourd’hui.'); return; }
    setBusy(true); setError('');
    try { setResult(await submitSlotRequest(parsed.data)); } catch (e) {
      setError(e instanceof Error ? e.message : 'Demande non envoyée. Réessaie.');
      if (!legacy) setRefresh(n => n + 1);
    } finally { setBusy(false); }
  }
  if (result) return <EmptyState title="Demande enregistrée" description={result.email_sent ? 'Le coiffeur a reçu ta demande dans son espace et par e-mail. Ce n’est pas une réservation confirmée.' : 'Ta demande est visible dans l’espace du coiffeur, mais la notification e-mail n’a pas pu être envoyée. Ce n’est pas une réservation confirmée.'} compact/>;
  return <form className="blade-local-form" onSubmit={submit}>
    <p className="blade-note"><Icon name={mode === 'deplacement' ? 'home' : 'pin'}/> {mode === 'deplacement' ? 'Chez toi — LCS Barber se déplace' : 'Tu viens chez LCS Barber'}</p>
    <div className="blade-fields">
      <div className="blade-field"><label htmlFor={`${id}-name`}>Nom</label><input id={`${id}-name`} name="client_name" autoComplete="name" required minLength={2} maxLength={100} defaultValue={session?.user.user_metadata.full_name ?? ''}/></div>
      <div className="blade-field"><label htmlFor={`${id}-email`}>E-mail</label><input id={`${id}-email`} name="client_email" type="email" autoComplete="email" required maxLength={255} defaultValue={email}/></div>
      {legacy ? <>
        <div className="blade-field"><label htmlFor={`${id}-date`}>Date souhaitée</label><input id={`${id}-date`} name="requested_date" type="date" min={today} required/></div>
        <div className="blade-field"><label htmlFor={`${id}-time`}>Horaire souhaité</label><input id={`${id}-time`} name="requested_time" type="time" required/></div>
      </> : <fieldset className="blade-field-full grid gap-3 min-w-0" disabled={busy}>
        <legend>Choisis un jour et une heure (Paris)</legend>
        <div className="flex items-center justify-between gap-2">
          <BladeButton type="button" aria-label="Semaine précédente" disabled={week <= monday} onClick={() => moveWeek(-7)}>←</BladeButton>
          <strong aria-live="polite" className="text-center text-sm">{fmtDate(week)} – {fmtDate(addDaysIso(week, 6))}</strong>
          <BladeButton type="button" aria-label="Semaine suivante" onClick={() => moveWeek(7)}>→</BladeButton>
        </div>
        {calendar.loading ? <p role="status">Chargement des horaires…</p> : calendar.error ? <p role="alert">Horaires inaccessibles. <BladeButton type="button" onClick={() => setRefresh(n => n + 1)}>Réessayer</BladeButton></p> : <>
          <div className="blade-request-week">{days.map((day, i) =>
            <button type="button" key={day.date} disabled={day.disabled} aria-pressed={selected === day} aria-label={fmtDate(day.date)}
              className={`blade-choice ${selected === day ? 'active' : ''}`} onClick={() => { setDate(day.date); setTime(''); setError(''); }}>
              <small>{['Lu','Ma','Me','Je','Ve','Sa','Di'][i]}</small><strong>{day.date.slice(-2)}</strong>
            </button>)}</div>
          {days.every(d => d.disabled) && <p role="status">Aucun créneau disponible cette semaine.</p>}
          {selected && <div className="blade-choices blade-choices-small">{selected.slots.map(slot =>
            <button type="button" key={slot.time} disabled={slot.disabled} aria-pressed={time === slot.time}
              className={`blade-choice ${time === slot.time ? 'active' : ''}`} onClick={() => { setTime(slot.time); setError(''); }}>{slot.time}</button>)}</div>}
        </>}
        <input type="hidden" name="requested_date" value={date}/>
        <input type="hidden" name="requested_time" value={time}/>
      </fieldset>}
      <div className="blade-field blade-field-full"><label htmlFor={`${id}-message`}>Message (facultatif)</label><textarea id={`${id}-message`} name="message" maxLength={1000}/></div>
    </div>
    <p className="blade-note">La demande ne confirme pas de rendez-vous.</p>
    {!SLOT_REQUESTS_ACTIVE && <p className="blade-note" role="status">L’envoi des demandes sera disponible après activation de BLADE.</p>}
    {!session && <BladeButton asChild><Link to="/blade/connexion?espace=client">Se connecter pour envoyer une demande</Link></BladeButton>}
    {error && <p role="alert" className="blade-error">{error}</p>}
    <BladeButton type="submit" variant="default" disabled={!ready || !SLOT_REQUESTS_ACTIVE || !session || busy}>{busy ? 'Envoi…' : 'Envoyer la demande'}</BladeButton>
  </form>;
}

function RequestsInbox() {
  return <RequestList requests={useSlotRequests()}/>;
}

export function RequestList({ requests, onValidate, onDecided }: {
  requests: ReturnType<typeof useSlotRequests>;
  onValidate?: (request: SlotRequest) => void;
  onDecided?: (sent: boolean) => void;
}) {
  const [decision, setDecision] = useState<{ request: SlotRequest; action: SlotAction } | null>(null);
  const { loading, error, data } = requests;
  if (loading && !data) return <p role="status" className="blade-note">Chargement des demandes…</p>;
  if (error) return <p role="alert" className="blade-error">Impossible de charger les demandes : {error}</p>;
  if (!data?.length) return <EmptyState title="Aucune demande de créneau" compact/>;
  return <><ul className="blade-slot-requests">{data.map(r => <li key={r.id}>
    <header><strong>{r.client_name}</strong><span>{r.status === 'completed' ? 'Complétée' : 'Demande de créneau'}</span></header>
    <p>{fmtDate(r.requested_date)} · {r.requested_time.slice(0,5)} · {r.mode === 'deplacement' ? 'Chez le client' : 'Chez LCS Barber'}</p>
    <span>{r.client_email}</span>
    {r.message && <p>{r.message}</p>}
    {r.status === 'completed' && <>
      <p><strong>Ta question</strong> — {r.pro_note}</p>
      <p><strong>Réponse du client</strong> — {r.client_reply}</p>
    </>}
    <small>Reçue le {new Date(r.created_at).toLocaleString('fr-FR')}</small>
    {onValidate && <div className="flex flex-wrap justify-end gap-2 mt-4">
      <BladeButton variant="default" onClick={() => onValidate(r)}>Valider</BladeButton>
      {onDecided && r.status && <>
        <BladeButton variant="outline" onClick={() => setDecision({ request: r, action: 'ask_info' })}>Demander des infos</BladeButton>
        <BladeButton variant="outline" onClick={() => setDecision({ request: r, action: 'refuse' })}>Refuser</BladeButton>
      </>}
    </div>}
  </li>)}</ul>
  {decision && onDecided && <Modal title={decision.action === 'refuse' ? 'Refuser la demande' : 'Demander des infos'} onClose={() => setDecision(null)}>
    <p className="blade-note">{decision.request.client_name} · {fmtDate(decision.request.requested_date)} · {decision.request.requested_time.slice(0, 5)}</p>
    <RequestMessage action={decision.action} save={async note => {
      const sent = await decideSlotRequest(decision.request.id, decision.action, note);
      setDecision(null);
      onDecided(sent);
    }}/>
  </Modal>}</>;
}

function RequestMessage({ action, save }: { action: SlotAction | 'complete'; save: (text: string) => Promise<void> }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const optional = action === 'refuse';
  const max = action === 'complete' ? 1000 : 500;
  const label = optional ? 'Motif (facultatif)' : action === 'complete' ? 'Ta réponse' : 'Message au client';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const text = String(new FormData(event.currentTarget).get('text') ?? '').trim();
    if (!optional && Array.from(text).length < 3) return setError('Écris au moins 3 caractères.');
    setBusy(true);
    setError('');
    try { await save(text); }
    catch { setError('Enregistrement impossible. Recharge la page pour vérifier la demande.'); }
    finally { setBusy(false); }
  }
  return <form className="blade-local-form" onSubmit={submit}>
    <div className="blade-field">
      <label htmlFor={id}>{label} · {optional ? '500 caractères maximum' : `3 à ${max} caractères`}</label>
      <textarea id={id} name="text" required={!optional} maxLength={max} disabled={busy}/>
    </div>
    {error && <p role="alert" className="blade-error">{error}</p>}
    <BladeButton type="submit" variant="default" disabled={busy}>{busy ? 'Envoi…' : optional ? 'Refuser la demande' : 'Envoyer'}</BladeButton>
  </form>;
}

export function ClientSlotRequest() {
  const { id = '' } = useParams();
  const { session, ready } = useSession();
  if (!ready) return <p role="status">Chargement…</p>;
  if (!slotRequestSchema.shape.request_id.safeParse(id).success) return <EmptyState title="Lien de demande invalide"/>;
  if (!session) return <EmptyState title="Connecte-toi pour voir ta demande" action={<BladeButton asChild>
    <Link to={`/blade/connexion?espace=client&next=${encodeURIComponent('/blade/client/demande/' + id)}`}>Se connecter</Link>
  </BladeButton>}/>;
  return <ClientRequestDetails key={session.user.id + id} id={id}/>;
}

function ClientRequestDetails({ id }: { id: string }) {
  const { data: request, loading, error } = useMySlotRequest(id);
  const [reply, setReply] = useState<{ text: string; sent: boolean } | null>(null);
  if (loading) return <p role="status">Chargement de la demande…</p>;
  if (!request) return <EmptyState title={error ?? 'Demande introuvable'}/>;
  const status = reply ? 'completed' : request.status;
  return <>
    <PageHeading title="Ma demande de créneau"/>
    <Section title="LCS Barber">
      <p>{fmtDate(request.requested_date)} · {request.requested_time.slice(0, 5)} · {request.mode === 'deplacement' ? 'Chez toi' : 'Chez LCS Barber'}</p>
      {request.message && <p className="break-words">{request.message}</p>}
      {request.pro_note && <p className="break-words"><strong>Message du professionnel</strong> — {request.pro_note}</p>}
      {status === 'info_requested' && <RequestMessage action="complete" save={async text => {
        const sent = await completeSlotRequest(id, text);
        setReply({ text, sent });
      }}/>}
      {status === 'completed' && <>
        <p className="break-words"><strong>Ta réponse</strong> — {reply?.text ?? request.client_reply}</p>
        <p role="status">Demande complétée. Ta réponse est enregistrée. {reply?.sent === false && 'Le professionnel n’a pas été prévenu par e-mail. '}Le rendez-vous reste à confirmer.</p>
      </>}
      {status === 'refused' && <p>Ta demande n’a pas pu être acceptée.</p>}
      {status === 'open' && <p>Ta demande attend la validation du professionnel.</p>}
    </Section>
  </>;
}

export function ProfessionalRequests() {
  const { session, ready, isAdmin } = useSession();
  if (!ready) return <p className="blade-note" role="status">Chargement…</p>;
  if (!session || !isAdmin) return <EmptyState title="Connexion professionnelle requise" compact/>;
  if (!SLOT_REQUESTS_ACTIVE) return <p className="blade-note">Les demandes de créneau apparaîtront ici après activation de BLADE.</p>;
  return <RequestsInbox/>;
}
