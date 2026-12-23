// Accueil de l'espace pro : lien du profil à partager, et annonce tant que l'agenda ou le niveau ne sont pas remplis.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { BladeButton, Icon } from './common';
import { isoDate, readAnnouncement, useMyAnnouncements } from './data';
import { splitAnnouncement } from './updates-model';
import { profileLink } from './customization-data';
import { myLevel } from './level';
import { agendaOpen, profileUrl } from './pro-home-model';

/** Copier ou partager l'adresse publique du profil (bio Instagram, message à un client). */
export function ShareProfile({ provider, name }: { provider: string; name: string | null }) {
  const [slug, setSlug] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let alive = true;
    setSlug(null);
    // En cas d'échec, le lien avec l'identifiant fonctionne aussi.
    profileLink(provider).then(l => { if (alive) setSlug(l?.slug ?? null); }).catch(() => undefined);
    return () => { alive = false; };
  }, [provider]);
  const url = profileUrl(window.location.origin, slug ?? provider);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setMessage('Lien copié. Tu peux le coller dans ta bio Instagram ou dans un message.'); }
    catch { input.current?.select(); setMessage('Copie impossible ici : le lien est sélectionné, copie-le à la main.'); }
  };
  const share = async () => {
    try { await navigator.share({ title: name ?? 'BLADE', text: 'Prends rendez-vous avec moi sur BLADE', url }); }
    catch (e) { if ((e as Error).name !== 'AbortError') await copy(); }
  };
  return <section className="blade-section blade-share">
    <div className="blade-section-heading"><h2>Partage ton profil</h2></div>
    <p className="blade-note">Mets ce lien dans ta bio Instagram ou envoie-le à tes clients : ils voient ton travail et tes prestations.</p>
    <div className="blade-share-row">
      <input ref={input} readOnly value={url} aria-label="Lien de ton profil" onFocus={e => e.target.select()}/>
      <BladeButton type="button" variant="default" onClick={() => void copy()}>Copier le lien</BladeButton>
      {typeof navigator.share === 'function' && <BladeButton type="button" onClick={() => void share()}>Partager</BladeButton>}
      <BladeButton asChild><a href={url} target="_blank" rel="noopener noreferrer">Voir mon profil</a></BladeButton>
    </div>
    {message && <p className="blade-note" role="status">{message}</p>}
    <details><summary>Où le mettre sur Instagram ?</summary><p className="blade-note">Ouvre ton profil Instagram, puis « Modifier le profil », « Liens » et « Ajouter un lien externe ». Colle ton lien et valide.</p></details>
  </section>;
}

/** Annonce affichée seulement s'il reste quelque chose à faire ; une lecture en échec n'affiche rien. */
function StartNotice({ provider }: { provider: string }) {
  const [todo, setTodo] = useState({ agenda: false, level: false });
  useEffect(() => {
    let alive = true;
    const today = new Date(), end = new Date(today); end.setDate(end.getDate() + 90);
    void Promise.all([
      Promise.resolve((supabase as SupabaseClient).rpc('blade_agenda_hours', { p_from: isoDate(today), p_to: isoDate(end) })).then(({ data, error }) => !error && !agendaOpen(data), () => false),
      myLevel().then(r => !!r && !r.level, () => false),
    ]).then(([agenda, level]) => { if (alive) setTodo({ agenda, level }); });
    return () => { alive = false; };
  }, [provider]);
  if (!todo.agenda && !todo.level) return null;
  return <section className="blade-section blade-start-notice" aria-label="Nouveau sur BLADE">
    <div className="blade-section-heading"><h2>Nouveau sur BLADE</h2></div>
    <ul>
      {todo.agenda && <li><div><strong>Ouvre ton agenda</strong><p>Indique tes jours et tes heures : les clients verront tes créneaux libres.</p></div><BladeButton asChild variant="default"><Link to="/blade/pro/agenda"><Icon name="calendar"/>Ouvrir mon agenda</Link></BladeButton></li>}
      {todo.level && <li><div><strong>Indique ton niveau</strong><p>Débutant, intermédiaire ou confirmé : il s’affiche sur ton profil.</p></div><BladeButton asChild variant={todo.agenda ? 'outline' : 'default'}><Link to="/blade/pro/profil#niveau">Choisir mon niveau</Link></BladeButton></li>}
    </ul>
  </section>;
}

function Announcements() {
  const [refresh, setRefresh] = useState(0);
  const { data } = useMyAnnouncements(refresh);
  async function dismiss(id: string) {
    try { await readAnnouncement(id); setRefresh(n => n + 1); }
    catch { /* Garde le message si la lecture échoue. */ }
  }
  return <>{data?.map(a => <section key={a.id} className="blade-section blade-start-notice">
    <div className="blade-section-heading"><h2>{a.title}</h2></div>
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{splitAnnouncement(a.body).map((part, i) =>
      part.link ? <a key={i} className="blade-text-link" href={part.text}>{part.text}</a> : part.text)}</p>
    <BladeButton onClick={() => dismiss(a.id)}>J’ai compris</BladeButton>
  </section>)}</>;
}

export function ProHome({ provider, name }: { provider: string; name: string | null }) {
  return <><Announcements key={provider}/><StartNotice provider={provider}/><ShareProfile provider={provider} name={name}/></>;
}
