import { useState } from 'react';
import { BladeButton, Section } from './common';
import { createAnnouncement, sendAnnouncement, useAdminAnnouncements, type AnnouncementTarget } from './data';
import { freshUpdates, PRO_UPDATES, suggestAnnouncement } from './updates-model';

const canEmail = (p: AnnouncementTarget) => p.has_email && !p.opted_out;
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];

export function NotificationsTab() {
  const [refresh, setRefresh] = useState(0);
  const { data, loading, error } = useAdminAnnouncements(refresh);
  const [history, targets] = data ?? [[], []];
  const [updates, setUpdates] = useState<string[] | null>(null);
  const checked = updates ?? freshUpdates(PRO_UPDATES, history[0]?.created_at ?? null).map(u => u.id);
  const [selected, setSelected] = useState<string[]>([]);
  const [email, setEmail] = useState(true);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string[]>([]);
  const chosen = targets.filter(p => selected.includes(p.provider_id));
  const disabled = busy || loading;
  const reload = () => setRefresh(n => n + 1);

  function suggest() {
    if (edited && !window.confirm('Remplacer ton titre et ton message par la suggestion ?')) return;
    const draft = suggestAnnouncement(PRO_UPDATES.filter(u => checked.includes(u.id)));
    setTitle(draft.title);
    setBody(draft.body);
    setEdited(false);
  }

  async function send(people: AnnouncementTarget[], subject: string, existingId?: string) {
    const notifications = existingId ? 0 : people.length;
    const byEmail = !!existingId || email;
    const emails = byEmail ? people.filter(canEmail).length : 0;
    if (disabled || !window.confirm(`Envoyer « ${subject} » ?\n${notifications} notification(s) dans l’espace pro\n${emails} e-mail(s)`)) return;
    setBusy(true);
    setFeedback([]);
    try {
      const id = existingId ?? await createAnnouncement(subject, body.trim(), people.map(p => p.provider_id), email);
      if (!existingId) {
        setTitle(''); setBody(''); setEdited(false); setSelected([]); setUpdates(null);
      }
      for (const p of people) {
        let result = 'Notification uniquement.';
        if (byEmail && canEmail(p)) {
          try { result = await sendAnnouncement(id, p.provider_id); }
          catch { result = 'Envoi non confirmé. Vérifie l’historique avant de réessayer.'; }
        }
        setFeedback(lines => [...lines, `${p.name} — ${result}`]);
      }
    } catch (e) {
      setFeedback([e instanceof Error ? e.message : 'Création non confirmée. Vérifie l’historique.']);
    } finally {
      setBusy(false);
      reload();
    }
  }

  const report = <div role="status">{feedback.map((line, i) => <p key={i} className="blade-note">{line}</p>)}</div>;
  if (!data) return <Section title="Notifications">{report}{error
    ? <p className="blade-form-error" role="alert">{error} <button className="blade-text-link" onClick={reload}>Réessayer</button></p>
    : <p role="status">Chargement…</p>}</Section>;

  return <>
    <Section title="Notifications">
      <h3>Nouveautés</h3>
      {PRO_UPDATES.map(u => <label key={u.id} className="blade-switch">
        <input type="checkbox" disabled={disabled} checked={checked.includes(u.id)} onChange={() => setUpdates(toggle(checked, u.id))}/>
        <span>{u.title}</span>
      </label>)}
      <BladeButton disabled={disabled || !checked.length} onClick={suggest}>Suggérer le mail</BladeButton>
      <label className="blade-field"><span>Titre ({title.length}/120)</span>
        <input disabled={disabled} minLength={3} maxLength={120} value={title} onChange={e => { setTitle(e.target.value); setEdited(true); }}/>
      </label>
      <label className="blade-field"><span>Message ({body.length}/3000)</span>
        <textarea disabled={disabled} rows={10} minLength={10} maxLength={3000} value={body} onChange={e => { setBody(e.target.value); setEdited(true); }}/>
      </label>
      <details><summary>Aperçu de l’e-mail</summary>
        <strong>{title.trim()}</strong>
        <p>Bonjour {chosen[0]?.name ?? '[nom]'},</p>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{body.trim()}</p>
        <p>À bientôt,<br/>L’équipe BLADE</p>
        <small>Tu reçois ce message parce que tu as un compte professionnel BLADE. Ne plus recevoir ces rappels</small>
      </details>
      <h3>Prestataires ({chosen.length}/200)</h3>
      <p className="blade-note">Les prestataires désinscrits ou sans e-mail reçoivent uniquement la notification dans leur espace pro. 50 e-mails par jour au maximum.</p>
      <label className="blade-switch"><input type="checkbox" disabled={disabled || !targets.length}
        checked={!!targets.length && chosen.length === targets.length}
        onChange={e => setSelected(e.target.checked ? targets.map(p => p.provider_id) : [])}/><span>Tout sélectionner</span></label>
      <div className="blade-provider-list">{targets.map(p => <article key={p.provider_id}>
        <label className="blade-switch"><input type="checkbox" disabled={disabled} checked={selected.includes(p.provider_id)}
          onChange={() => setSelected(toggle(selected, p.provider_id))}/>
          <span><strong>{p.name}</strong>{p.opted_out && ' · Désinscrit des e-mails'}{!p.has_email && ' · Sans e-mail'}</span>
        </label>
      </article>)}</div>
      {chosen.length > 200 && <p className="blade-form-error">Choisis au maximum 200 prestataires.</p>}
      <div className="blade-reminder-bulk">
        <label className="blade-switch"><input type="checkbox" disabled={disabled} checked={email} onChange={e => setEmail(e.target.checked)}/>
          <span>Envoyer aussi par e-mail</span></label>
        <BladeButton variant="default" disabled={disabled || !chosen.length || chosen.length > 200 || title.trim().length < 3 || body.trim().length < 10}
          onClick={() => send(chosen, title.trim())}>{busy ? 'Envoi en cours…' : 'Envoyer'}</BladeButton>
      </div>
      {report}
    </Section>
    <Section title="Historique des annonces" action={<BladeButton disabled={disabled} onClick={reload}>Actualiser</BladeButton>}>
      {!history.length && <p className="blade-note">Aucune annonce pour le moment.</p>}
      <div className="blade-provider-list">{history.map(a => {
        const missing = new Set(a.recipients.filter(r => r.email_requested && !r.sent_at && !r.pending).map(r => r.provider_id));
        const retry = targets.filter(p => missing.has(p.provider_id) && canEmail(p));
        return <article key={a.id}>
          <div>
            <h3>{a.title}</h3>
            <p>{new Date(a.created_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}</p>
            <p>Lus {a.recipients.filter(r => r.read_at).length}/{a.recipients.length} · E-mails envoyés {a.recipients.filter(r => r.sent_at).length} · Échecs {a.recipients.filter(r => r.failed_at).length} · Non confirmés {a.recipients.filter(r => r.pending).length}</p>
            <details><summary>Détail</summary>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{a.body}</p>
              {a.recipients.map(r => <p key={r.provider_id}>{r.name} · {r.read_at ? 'Lu' : 'Non lu'} · {r.sent_at ? 'E-mail envoyé' : r.pending ? 'E-mail non confirmé' : r.failed_at ? 'Échec' : r.email_requested ? 'E-mail non envoyé' : 'Sans e-mail'}</p>)}
            </details>
          </div>
          <BladeButton disabled={disabled || !retry.length} onClick={() => send(retry, a.title, a.id)}>Renvoyer les e-mails manquants ({retry.length})</BladeButton>
        </article>;
      })}</div>
    </Section>
  </>;
}
