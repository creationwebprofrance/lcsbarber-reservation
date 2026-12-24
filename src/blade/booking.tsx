import { endTime, fmtDuration } from './duration';
import { priceText } from './price-label';
// BLADE client booking, shaped by the provider's page settings (places, step order, message, conditions, questions).
// The browser only collects choices; blade-booking recomputes slots, price, answers and status.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { BladeButton, EmptyState, Icon, PageHeading, Section, ArrowRight } from './common';
import { Field } from './provider';
import { bladeBooking, fmtDate, fmtPrice, useSession, type BookingCreated, type BookingsCreated, type BookingQuote, type Service } from './data';
import { bookingRequest, type CartItem, bookingPlace, durationLabel, servicePrice, servicePriceText } from './booking-place';
import { fixedMode } from './model';
import { shownAddress } from './customization-model';
import { CART_CONFLICT, cartConflict, bookingTotals, DOMICILE_OFFERS, PHONE_OK, allowedModes, checkAnswers, modeLabel, serviceDuration, stepsFor, type Mode, type StepKey } from '../../supabase/functions/_shared/blade-booking-rules';
import { RequestSlot } from './requests';
import { DepositButton } from './live';
import { pageOf, useMediaUrls, usePublicPage, type PublicPage } from './customization-data';
import { BrandLogo, BrandScope, ServiceGroups } from './brand';
import { canBook } from './discovery-model';
import { heroTradeOf } from './trades-model';

const STEP_LABEL: Record<StepKey, string> = { service: 'Prestation', place: 'Lieu', date: 'Date', time: 'Horaire', recap: 'Récapitulatif' };

function appointmentTime(start: string, duration: number) {
  const end = endTime(start, duration);
  return `${start} → ${end}${end <= start ? ' le lendemain' : ''}`;
}

export function Reserve() {
  const { session, ready } = useSession();
  const [params] = useSearchParams();
  const pro = params.get('pro');
  const prestation = params.get('prestation');
  const lieu = bookingPlace(params.get('lieu'), allowedModes('both'));
  const page = usePublicPage(pro && /^[0-9a-f-]{36}$/i.test(pro) ? pro : null);
  if (!ready) return <p role="status">Chargement…</p>;
  if (!pro) return <><PageHeading title="Réserver"/><EmptyState icon="search" title="Choisis d’abord un professionnel" description="Trouve un professionnel près de chez toi, puis réserve depuis sa page." action={<BladeButton asChild variant="default"><Link to="/blade/client">Trouver un professionnel</Link></BladeButton>}/></>;
  const back = new URLSearchParams({ pro });
  if (prestation) back.set('prestation', prestation);
  if (lieu) back.set('lieu', lieu);
  const categorie = params.get('categorie');
  if (categorie) back.set('categorie', categorie);
  if (!session) return <><PageHeading title="Réserver" description="Choisis ta prestation et ton créneau."/><EmptyState title="Connexion requise" description="Connecte-toi pour réserver un rendez-vous." action={<BladeButton asChild variant="default"><Link to={`/blade/connexion?espace=client&next=${encodeURIComponent(`/blade/client/reserver?${back}`)}`}>Se connecter</Link></BladeButton>}/></>;
  if (page.loading) return <p role="status">Chargement…</p>;
  if (!page.data) return <><PageHeading title="Réserver"/><EmptyState icon="user" title="Professionnel introuvable" description="Ce professionnel ne prend pas de rendez-vous en ligne pour le moment." action={<BladeButton asChild><Link to="/blade/client">Rechercher un professionnel</Link></BladeButton>}/></>;
  if (!canBook(page.data)) return <EmptyState icon="scissors" title="Profil incomplet" description="Ce professionnel ne propose pas encore de prestation avec un tarif." action={<BladeButton asChild><Link to={`/blade/profil/${page.data.provider_id}`}>Voir le profil</Link></BladeButton>}/>;
  return <BookingFlow key={`${session.user.id}:${page.data.provider_id}:${lieu}:${prestation}`} data={page.data} initialPlace={lieu} initialService={prestation}/>;
}

function BookingFlow({ data, initialService, initialPlace }: { data: PublicPage; initialPlace: Mode | null; initialService: string | null }) {
  const { session } = useSession();
  const navigate = useNavigate();
  const settings = pageOf(data);
  const modes = allowedModes(settings.booking_modes);
  const steps = stepsFor(settings.step_order, settings.booking_modes);
  const isLcs = data.is_lcs;
  const fixed = fixedMode(modes);
  const offeredHere = (s: Service, m: Mode | null) => servicePrice(s, isLcs, m) !== null;
  const place = bookingPlace(initialPlace, modes);
  const preset = data.services.find(s => s.id === initialService && offeredHere(s, fixed ?? place)) ?? null;
  const [service, setService] = useState<Service | null>(preset);
  const [step, setStep] = useState<StepKey>(() => {
    if (place) return steps.find(s => s !== 'place' && (s !== 'service' || !preset)) ?? 'recap';
    return preset && steps[0] === 'service' ? steps[1] : steps[0];
  });
  const [choice, setMode] = useState<Mode | null>(place);
  const mode = fixed ?? choice;
  const [address, setAddress] = useState('');
  const [addressOk, setAddressOk] = useState('');
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const meta = session?.user.user_metadata ?? {};
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [rulesAck, setRulesAck] = useState(false);
  const [slots, setSlots] = useState<{ loading: boolean; list: string[]; error: string | null; maxDuration?: Record<string, number> }>({ loading: false, list: [], error: null });
  const dateFirst = settings.step_order === 'date';
  const slotService = dateFirst ? undefined : service?.id;
  const [quote, setQuote] = useState<{ loading: boolean; data: BookingQuote | null; error: string | null }>({ loading: false, data: null, error: null });
  const [person, setPerson] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  useEffect(() => { setSendError(null); }, [step, addressOk]);
  // Même contrôle des indisponibilités pour les horaires historiques LCS et les autres agendas.
  const [proDays, setProDays] = useState<{ loading: boolean; list: { date: string }[]; error: string | null }>({ loading: false, list: [], error: null });
  useEffect(() => {
    if (step !== 'date' || !mode) return;
    let alive = true; setProDays({ loading: true, list: [], error: null });
    bladeBooking<{ days: string[] }>({ action: 'days', provider_id: data.provider_id, service_id: slotService, mode })
      .then(r => alive && setProDays({ loading: false, list: r.days.map(date => ({ date })), error: null }))
      .catch(e => alive && setProDays({ loading: false, list: [], error: e.message }));
    return () => { alive = false; };
  }, [step, mode, data.provider_id, slotService]);
  const { list: dayList, loading: daysLoading, error: daysError } = proDays;
  const salon = shownAddress(settings, isLcs) || settings.city || 'Adresse communiquée à la réservation';

  useEffect(() => { if (!name && (meta.full_name || meta.name)) setName(meta.full_name || meta.name); }, [meta.full_name, meta.name, name]);

  useEffect(() => {
    if (step !== 'time' || !mode || !date) return;
    let alive = true; setSlots({ loading: true, list: [], error: null });
    bladeBooking<{ slots: string[]; maxDuration?: Record<string, number> }>({ action: 'slots', provider_id: data.provider_id, service_id: slotService, mode, date })
      .then(r => alive && setSlots({ loading: false, list: r.slots, maxDuration: r.maxDuration, error: null }))
      .catch(e => alive && setSlots({ loading: false, list: [], error: e.message }));
    return () => { alive = false; };
  }, [step, slotService, mode, date, data.provider_id]);

  const needsAddress = mode === 'deplacement' && !addressOk;
  useEffect(() => {
    if (step !== 'recap' || !service || !mode || !date || !time || needsAddress) { setQuote({ loading: false, data: null, error: null }); return; }
    let alive = true; setQuote({ loading: true, data: null, error: null });
    bladeBooking<BookingQuote>({ action: 'quote', service_id: service.id, mode, date, time, address: addressOk })
      .then(r => alive && setQuote({ loading: false, data: r, error: null }))
      .catch(e => alive && setQuote({ loading: false, data: null, error: e.message }));
    return () => { alive = false; };
  }, [step, service, mode, date, time, addressOk, needsAddress]);

  const done = (s: StepKey) => s === 'service' ? !!service : s === 'place' ? !!mode : s === 'date' ? !!date : s === 'time' ? !!time : false;
  const canOpen = (s: StepKey) => steps.slice(0, steps.indexOf(s)).every(done);
  const next = (from: StepKey) => setStep(steps[steps.indexOf(from) + 1] ?? 'recap');
  function chooseTime(t: string) {
    setTime(t);
    // Avec l’ordre « date d’abord », le serveur indique la durée disponible par créneau.
    if (dateFirst && place && service && fitsCart(service, t)) {
      setStep('recap');
      return;
    }
    if (dateFirst) setService(null);
    next('time');
  }
  const canChangePlace = !fixed && steps[0] === 'service';
  const rules = settings.booking_rules;

  const fitsCart = (s: Service, t: string) => {
    const duration = serviceDuration(s, mode);
    return offeredHere(s, mode) && (!dateFirst || duration <= (slots.maxDuration?.[t] ?? Infinity))
      && !!date && !cartConflict(cart, { date, time: t, duration });
  };
  const candidates = dateFirst ? data.services : service ? [service] : [];
  const shortest = step === 'time' ? candidates.filter(s => offeredHere(s, mode))
    .sort((a, b) => serviceDuration(a, mode) - serviceDuration(b, mode))[0] : null;
  const freeTimes = shortest ? slots.list.filter(t => fitsCart(shortest, t)) : [];
  const conflict = service && date && time && cartConflict(cart, { date, time, duration: serviceDuration(service, mode) });
  const current: CartItem | null = step === 'recap' && service && mode && date && time && !needsAddress && quote.data
    ? { service, mode, date, time, address: addressOk, person, duration: serviceDuration(service, mode), estimate: quote.data } : null;
  const selectionItems = current ? [...cart, current] : cart;
  const count = selectionItems.length;
  const totals = bookingTotals(selectionItems.map(i => i.estimate));
  const estimated = selectionItems.some(item => !!item.estimate.price_label);
  const summary = count > 1 && <p className="blade-note">{estimated ? 'Total estimé' : 'Total général'} pour {count} rendez-vous : <strong>{fmtPrice(totals.total)}</strong>{totals.deposit > 0 && <> · Acomptes au total : <strong>{fmtPrice(totals.deposit)}</strong></>}</p>;

  function addAnother() {
    if (!current || conflict || count >= 5 || sending) return;
    setCart(selectionItems);
    setService(null); setPerson(''); setDate(null); setTime(null);
    setQuote({ loading: false, data: null, error: null }); setSendError(null);
    setStep(steps[0]);
  }

  // Le rendez-vous repris devient celui du formulaire.
  function resume(index: number, edit = false) {
    const item = cart[index];
    if (!item || sending) return;
    const remaining = cart.filter((_, n) => n !== index);
    if (edit && current) remaining.push(current);
    setCart(remaining);
    setService(item.service); setMode(item.mode); setPerson(item.person);
    setAddress(item.address); setAddressOk(item.address);
    setDate(item.date); setTime(edit ? null : item.time);
    setSlots({ loading: false, list: [], error: null });
    setQuote({ loading: false, data: edit ? null : item.estimate, error: null });
    setSendError(null); setStep(edit ? 'time' : 'recap');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!current || conflict || inFlight.current) return;
    if (!PHONE_OK(phone)) { setSendError('Numéro de téléphone invalide (10 chiffres minimum).'); return; }
    const checked = checkAnswers(settings.custom_questions, answers);
    if (checked.error) { setSendError(checked.error); return; }
    if (rules && !rulesAck) { setSendError(`Accepte les conditions de ${data.name} pour réserver.`); return; }
    inFlight.current = true;
    setSending(true); setSendError(null);
    try {
      const r = await bladeBooking<BookingCreated | BookingsCreated>({ ...bookingRequest(selectionItems),
        name: name.trim(), phone: phone.trim(), notes: notes.trim() || undefined, answers, rules_ack: rulesAck });
      const id = 'booking_ids' in r ? `${r.booking_ids[0]}&nb=${r.booking_ids.length}` : r.booking_id;
      navigate(`/blade/client/confirmation?rdv=${id}&statut=${r.status}&acompte=${r.deposit}&total=${r.total}&pro=${data.provider_id}${r.estimated ? "&estime=1" : ""}`);
    } catch (err) {
      const { message, index } = err as Error & { index?: number };
      const item = selectionItems[index ?? -1];
      setSendError(item ? `Rendez-vous n°${index! + 1} (${item.estimate.quote.label}, ${fmtDate(item.date)} à ${item.time}) : ${message}` : message);
      if (count === 1 && /créneau/i.test(message)) { setTime(null); setStep('time'); }
      inFlight.current = false; setSending(false);
    }
  }

  const duration = service && mode ? serviceDuration(service, mode) : null;
  const schedule = time && duration ? appointmentTime(time, duration) : null;
  const selection: [string, string][] = [
    ['Prestation', service ? (mode === 'domicile' && isLcs && DOMICILE_OFFERS[service.name] ? DOMICILE_OFFERS[service.name].label : service.name) : '—'],
  ];
  if (duration) selection.push(['Durée', fmtDuration(duration)]);
  if (!fixed) selection.push(['Lieu', mode ? modeLabel(mode, data.name) : '—']);
  if (fixed === 'domicile') selection.push(['Adresse', salon]);
  selection.push(['Date', date ? fmtDate(date) : '—'], ['Horaire', schedule ?? time ?? '—']);
  if (person.trim()) selection.push(['Pour', person.trim()]);
  if (current && cart.length) selection.push([current.estimate.price_label ? 'Total estimé' : 'Prix', fmtPrice(current.estimate.quote.total)]);
  const addressField = <div className="blade-fields" style={{ marginTop: 16 }}>
    <Field label="Ton adresse complète" value={address} onChange={v => { setAddress(v); setAddressOk(''); }} required/>
    <BladeButton type="button" variant="default" disabled={address.trim().length < 8} onClick={() => { setAddressOk(address.trim()); if (step === 'place') next('place'); }}>{step === 'place' ? 'Continuer' : 'Calculer le prix'} <ArrowRight size={16}/></BladeButton>
  </div>;

  return <BrandScope accent={settings.accent_color} font={settings.font_key}>
    <PageHeading title="Réserver" description={`${data.name} · choisis ta prestation et ton créneau.`}/>
    {settings.welcome_message && <p className="blade-brand-welcome">{settings.welcome_message}</p>}
    <ol className="blade-steps">{steps.map((s, i) => <li key={s}><BladeButton aria-pressed={step === s} className={step === s ? 'active' : ''} disabled={sending || !canOpen(s)} onClick={() => canOpen(s) && setStep(s)}><span>{i + 1}</span>{STEP_LABEL[s]}</BladeButton></li>)}</ol>
    {cart.length > 0 && <BladeButton type="button" disabled={sending} onClick={() => resume(cart.length - 1)}>{current ? 'Retirer le rendez-vous en cours' : 'Abandonner cet ajout et revenir au récapitulatif'}</BladeButton>}
    <div className="blade-two-columns">
      <Section key={step} className="blade-step-panel" title={STEP_LABEL[step]}>
        {step === 'service' && (!data.services.length ? <EmptyState icon="scissors" title="Aucune prestation disponible" compact/> :
          <ServiceGroups data={data}>{list => <div className="blade-choices">{list.map(s => {
            const tooLong = dateFirst && time && offeredHere(s, mode) && !fitsCart(s, time);
            const changePlace = canChangePlace && !offeredHere(s, mode);
            const offeredMode = changePlace ? 'deplacement' : mode;
            const ok = offeredHere(s, offeredMode) && !tooLong;
            return <button type="button" key={s.id} disabled={!ok} className={`blade-choice ${service?.id === s.id ? 'active' : ''}`} aria-pressed={service?.id === s.id} onClick={() => { setService(s); if (changePlace) setMode('deplacement'); if (!dateFirst) setTime(null); next('service'); }}>
            <strong>{s.name}</strong>{s.description && <small>{s.description}</small>}<span>{ok ? `${servicePriceText(s, isLcs, offeredMode)} · ${durationLabel(s, offeredMode)}${changePlace ? ' · chez toi uniquement' : ''}` : tooLong ? `Créneau trop court pour cette prestation (${durationLabel(s, offeredMode)})` : 'Non proposé pour ce lieu'}</span>
          </button>; })}</div>}</ServiceGroups>)}

        {!fixed && step === 'place' && <>
          <div className="blade-choices">
            {modes.includes('domicile') && <button type="button" className={`blade-choice ${mode === 'domicile' ? 'active' : ''}`} aria-pressed={mode === 'domicile'} disabled={!!service && !offeredHere(service, 'domicile')} onClick={() => { setMode('domicile'); setDate(null); setTime(null); setAddressOk(''); next('place'); }}>
              <strong><Icon name="pin" size={16}/> Le client se déplace</strong><small>{salon}</small>
              <span>{service ? (offeredHere(service, 'domicile') ? `${servicePriceText(service, isLcs, 'domicile')} · ${durationLabel(service, 'domicile')}${isLcs ? ' · sans frais de déplacement' : ''}` : 'Non proposé pour cette prestation') : 'Sans frais de déplacement'}</span>
            </button>}
            {modes.includes('deplacement') && <button type="button" className={`blade-choice ${mode === 'deplacement' ? 'active' : ''}`} aria-pressed={mode === 'deplacement'} onClick={() => { setMode('deplacement'); setDate(null); setTime(null); }}>
              <strong><Icon name="home" size={16}/> {data.name} se déplace</strong><small>Chez toi — frais de déplacement selon le trajet</small>
              <span>{service ? `${priceText(service)} + frais éventuels · ${durationLabel(service, 'deplacement')}` : ''}</span>
            </button>}
          </div>
          {mode === 'deplacement' && addressField}
        </>}

        {step === 'date' && mode && isLcs && !daysLoading && dayList.length > 0 && <RequestSlot mode={mode} modes={modes}/>}
        {step === 'date' && mode && (daysLoading ? <p role="status">Chargement des disponibilités…</p> : daysError ? <p role="alert">{daysError}</p> : !dayList.length
          ? (isLcs ? <><EmptyState title="Aucune disponibilité ouverte" description={`Envoie une demande de créneau, ${data.name} te recontacte.`} compact/><RequestSlot mode={mode} modes={modes}/></>
            : <EmptyState title="Aucune disponibilité ouverte" description={`${data.name} n’a pas de créneau libre dans les 3 prochains mois. Contacte-le directement.`} compact/>)
          : <div className="blade-choices blade-choices-small">{dayList.map(d => <button type="button" key={d.date} className={`blade-choice ${date === d.date ? 'active' : ''}`} aria-pressed={date === d.date} onClick={() => { setDate(d.date); setTime(null); next('date'); }}><strong>{fmtDate(d.date)}</strong></button>)}</div>)}

        {step === 'time' && (slots.loading ? <p role="status">Chargement des horaires…</p> : slots.error ? <p role="alert">{slots.error}</p> : !freeTimes.length
          ? <EmptyState title="Plus aucun horaire libre ce jour" description="Choisis une autre date." compact action={<BladeButton onClick={() => setStep('date')}>Changer de date</BladeButton>}/>
          : <div className="blade-choices blade-choices-small">{freeTimes.map(t => <button type="button" key={t} className={`blade-choice ${time === t ? 'active' : ''}`} aria-pressed={time === t} onClick={() => chooseTime(t)}><strong>{t}</strong></button>)}</div>)}

        {step === 'recap' && <form className="blade-local-form" onSubmit={submit}>
          {needsAddress ? addressField : quote.loading ? <p role="status">Calcul du prix…</p> : quote.error ? <p role="alert">{quote.error}</p> : quote.data && <dl className="blade-key-values">
            {schedule && <div><dt>Horaire prévu</dt><dd>{schedule} ({fmtDuration(duration)})</dd></div>}
            {quote.data.price_label && <div><dt>Tarif annoncé</dt><dd>{quote.data.price_label}</dd></div>}
            <div><dt>{quote.data.quote.label}</dt><dd>{fmtPrice(quote.data.quote.base)}</dd></div>
            {quote.data.quote.hourly > 0 && <div><dt>Supplément horaire</dt><dd>{fmtPrice(quote.data.quote.hourly)}</dd></div>}
            {quote.data.quote.sameDay > 0 && <div><dt>Réservation le jour même</dt><dd>{fmtPrice(quote.data.quote.sameDay)}</dd></div>}
            {quote.data.quote.sunday > 0 && <div><dt>Supplément dimanche</dt><dd>{fmtPrice(quote.data.quote.sunday)}</dd></div>}
            {mode === 'deplacement' && <div><dt>Déplacement ({quote.data.travel_minutes} min)</dt><dd>{fmtPrice(quote.data.quote.travel)}</dd></div>}
            <div><dt><strong>{quote.data.price_label ? 'Total estimé' : 'Total'}</strong></dt><dd><strong>{fmtPrice(quote.data.quote.total)}</strong></dd></div>
            {quote.data.deposit > 0 && <div><dt>Acompte à régler</dt><dd>{fmtPrice(quote.data.deposit)}</dd></div>}
          </dl>}
          {estimated && <p className="blade-note">Le prix final se décide avec le professionnel.</p>}
          {conflict && <p role="alert" className="blade-error">{CART_CONFLICT}</p>}
          {current && <>
            <label className="blade-field"><span>Pour qui ? (si ce n'est pas pour toi)</span>
              <input value={person} maxLength={60} onChange={e => setPerson(e.target.value.replace(/[\p{Cc}\u2028\u2029]/gu, ''))}/>
            </label>
            {count < 5 ? <BladeButton type="button" disabled={sending || !!conflict} onClick={addAnother}>Ajouter un autre rendez-vous</BladeButton>
              : <p className="blade-note">Tu as atteint la limite de 5 rendez-vous par réservation.</p>}
            {count > 1 && current.estimate.status === 'pending' && <p className="blade-note">Tu régleras chaque acompte séparément dans « Mes rendez-vous ».</p>}
          </>}
          {!needsAddress && quote.data && count === 1 && <p className="blade-note">{quote.data.status === 'pending' ? `Ton rendez-vous sera confirmé dès que ${data.name} aura reçu ton acompte (Revolut ou carte).` : 'Ton rendez-vous sera confirmé immédiatement.'}</p>}
          <div className="blade-fields">
            <Field label="Nom" value={name} onChange={setName} required/>
            <Field label="Téléphone" type="tel" value={phone} onChange={setPhone} required/>
            {settings.custom_questions.map(q => <label key={q.id} className="blade-field"><span>{q.label}{q.required ? ' *' : ''}</span>
              {q.type === 'text' ? <input value={answers[q.id] ?? ''} maxLength={300} required={q.required} onChange={e => setAnswers(a => ({ ...a, [q.id]: e.target.value }))}/>
                : <select value={answers[q.id] ?? ''} required={q.required} onChange={e => setAnswers(a => ({ ...a, [q.id]: e.target.value }))}><option value="">Choisir</option>{(q.type === 'yesno' ? ['Oui', 'Non'] : q.options ?? []).map(o => <option key={o}>{o}</option>)}</select>}
            </label>)}
            <Field label="Message (facultatif)" value={notes} onChange={setNotes}/>
          </div>
          {rules && <div className="blade-brand-welcome"><strong>Conditions de {data.name}</strong><p>{rules}</p><label className="blade-checkbox"><input type="checkbox" checked={rulesAck} onChange={e => setRulesAck(e.target.checked)}/>J’ai lu et j’accepte ces conditions</label></div>}
          {summary}
          {sendError && <p role="alert" className="blade-error">{sendError}</p>}
          <BladeButton type="submit" variant="default" disabled={sending || !current || !!conflict || name.trim().length < 2 || !phone.trim() || (!!rules && !rulesAck)}>{sending ? 'Enregistrement…' : count > 1 ? `Confirmer les ${count} rendez-vous` : 'Confirmer la réservation'}</BladeButton>
        </form>}
      </Section>
      <Section title="Ta sélection">
        {cart.map((item, index) => {
          const label = `rendez-vous n°${index + 1} du ${fmtDate(item.date)} à ${item.time}`;
          return <div key={index}>
            <p><strong>{index + 1}. {item.estimate.quote.label} · {item.estimate.price_label && 'Total estimé : '}{fmtPrice(item.estimate.quote.total)}</strong></p>
            {item.estimate.price_label && <p>Tarif annoncé : {item.estimate.price_label}</p>}
            <p>{item.person.trim() || 'Toi'} · {fmtDate(item.date)} · {appointmentTime(item.time, item.duration)} ({fmtDuration(item.duration)})</p>
            <p className="blade-note">{item.mode === 'deplacement' ? item.address : salon}</p>
            <div className="blade-secondary-links">
              {current && <button type="button" className="blade-text-link" aria-label={`Modifier le ${label}`} disabled={sending} onClick={() => resume(index, true)}>Modifier</button>}
              <button type="button" className="blade-text-link" aria-label={`Retirer le ${label}`} disabled={sending} onClick={() => { setCart(cart.filter((_, n) => n !== index)); setSendError(null); }}>Retirer</button>
            </div>
          </div>;
        })}
        {cart.length > 0 && <strong>Rendez-vous n°{cart.length + 1}</strong>}
        <dl className="blade-key-values">{selection.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}{mode === 'deplacement' && addressOk && <div><dt>Adresse</dt><dd>{addressOk} {fixed && service && time && !sending && <button type="button" className="blade-text-link" onClick={() => { setAddressOk(''); setQuote({ loading: false, data: null, error: null }); setStep('recap'); }}>Modifier l’adresse</button>}</dd></div>}</dl>
        {summary}
        <div className="blade-secondary-links"><Link to={`/blade/client/profil-professionnel?pro=${data.provider_id}`}>Profil de {data.name} <ArrowRight size={16}/></Link></div>
      </Section>
    </div>
  </BrandScope>;
}

/** Old recap route now lives inside the booking flow. */
export function Recap() { return <Navigate to="/blade/client/reserver" replace/>; }

/** En-tête animé de la confirmation : boucle vidéo du métier du pro (image fixe si l'utilisateur réduit les animations),
 *  son logo et une coche qui se dessine. Le pro vient de ?pro= (identifiant public) ; sans lui, vidéo barber sans logo. */
function ConfirmHero({ done, pro }: { done: boolean; pro: string | null }) {
  const page = usePublicPage(pro);
  const settings = page.data ? pageOf(page.data) : null;
  const urls = useMediaUrls([settings?.logo_path]);
  const trade = heroTradeOf(page.data?.trades);
  // Vidéo (4,7 Mo) seulement sur grand écran, sans économie de données ni animations réduites ; sinon l'image fixe.
  const still = typeof window === 'undefined' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !window.matchMedia?.('(min-width: 768px)').matches
    || !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  return <div className="blade-confirm-hero" aria-hidden="true">
    {still ? <img src={`/blade/metiers/${trade}.jpg`} alt=""/> : <video key={trade} src={`/blade/metiers/${trade}.mp4`} poster={`/blade/metiers/${trade}.jpg`} muted loop autoPlay playsInline preload="metadata"/>}
    <div className="blade-confirm-brand">
      {page.data && <span className="blade-confirm-logo"><BrandLogo url={settings?.logo_path ? urls[settings.logo_path] : undefined} name={page.data.name} logoStyle={settings?.logo_style}/><strong>{page.data.name}</strong></span>}
      {done && <svg className="blade-confirm-check" viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg>}
    </div>
  </div>;
}

export function Confirmation() {
  const [p] = useSearchParams();
  const id = p.get('rdv'); const status = p.get('statut'); const deposit = Number(p.get('acompte') || 0); const total = Number(p.get('total') || 0);
  if (!id) return <><PageHeading title="Confirmation"/><EmptyState title="Aucune réservation à confirmer" action={<BladeButton asChild variant="default"><Link to="/blade/client/reserver">Réserver</Link></BladeButton>}/></>;
  const pending = status === 'pending';
  const pro = p.get('pro');
  const count = Number(p.get('nb'));
  const many = Number.isInteger(count) && count >= 2 && count <= 5;
  const title = many ? `${count} ${pending ? 'réservations enregistrées' : 'rendez-vous confirmés'}` : pending ? 'Réservation enregistrée' : 'Rendez-vous confirmé';
  return <><ConfirmHero done={!pending} pro={pro && /^[0-9a-f-]{36}$/i.test(pro) ? pro : null}/><PageHeading title={title} description={many ? 'Retrouve chaque rendez-vous dans « Mes rendez-vous ».' : pending ? 'Il reste à régler l’acompte.' : 'À bientôt !'}/>
    <Section title={pending ? many ? 'Acomptes à régler' : 'Acompte à régler' : 'C’est noté'}>
      <p>{p.get('estime') === '1' ? 'Total estimé' : 'Total'} : <strong>{fmtPrice(total)}</strong>{pending && <> · {many ? 'Total des acomptes' : 'Acompte'} : <strong>{fmtPrice(deposit)}</strong></>}</p>
      {p.get('estime') === '1' && <p className="blade-note">Le prix final se décide avec le professionnel.</p>}
      {many ? pending && <p className="blade-note">Règle chaque acompte séparément dans « Mes rendez-vous ». Vérifie le montant sur le lien de paiement avant de payer. Le professionnel confirmera chaque rendez-vous après réception.</p> : pending ? <><p className="blade-note">Ton rendez-vous sera confirmé dès que le professionnel aura reçu l’acompte.</p><DepositButton bookingId={id}/></> : <p className="blade-note">Tu recevras un email de confirmation.</p>}
      <div className="blade-secondary-links"><Link to="/blade/client/rendez-vous">Mes rendez-vous <ArrowRight size={16}/></Link></div>
    </Section></>;
}
