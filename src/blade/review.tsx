// Page publique d'avis client (/blade/avis?t=<jeton>&note=<1-5>), ouverte depuis l'email de demande d'avis.
// Le jeton aléatoire est la seule donnée envoyée ; l'avis n'est enregistré qu'après un clic sur « Envoyer ».
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Star } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { BladeButton, BladeLogo, EmptyState, PageHeading } from './common';
import { useAsync } from './customization-data';

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Form = { ok: boolean; provider_name?: string; appointment_date?: string; service_name?: string | null; submitted?: boolean };

const day = (iso?: string) => iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' }) : '';

export function ClientReview() {
  const [params] = useSearchParams();
  const token = params.get('t') ?? '';
  const valid = TOKEN.test(token);
  const preset = Number(params.get('note'));
  const [rating, setRating] = useState(Number.isInteger(preset) && preset >= 1 && preset <= 5 ? preset : 0);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');
  const form = useAsync(async () => {
    if (!valid) return { ok: false } as Form;
    const { data, error } = await supabase.rpc('blade_review_form' as never, { p_token: token } as never);
    if (error) throw new Error('Service indisponible. Réessaie plus tard.');
    return (data ?? { ok: false }) as Form;
  }, [token]);
  const send = async () => {
    if (!rating) { setError('Choisis une note de 1 à 5 étoiles.'); return; }
    setState('busy'); setError('');
    const { data, error: e } = await supabase.rpc('blade_review_submit' as never, { p_token: token, p_rating: rating, p_comment: comment.trim() } as never);
    const r = data as { ok?: boolean; reason?: string } | null;
    if (e || !r?.ok) { setState('error'); setError(r?.reason === 'already' ? 'Tu as déjà donné ton avis pour ce rendez-vous. Merci !' : 'Ton avis n’a pas pu être enregistré. Réessaie dans un instant.'); return; }
    setState('done');
  };
  const f = form.data;
  const name = f?.provider_name ?? 'ton professionnel';
  return <div className="blade-app"><main className="blade-main blade-review-page" id="blade-content">
    <BladeLogo/>
    <PageHeading title="Ton avis"/>
    {form.loading ? <p role="status">Chargement…</p>
      : form.error ? <EmptyState icon="bell" title="Service indisponible" description={form.error}/>
      : !f?.ok ? <EmptyState icon="bell" title="Lien invalide" description="Ce lien d’avis n’est plus valable. Les liens restent ouverts 60 jours après le rendez-vous."/>
      : f.submitted || state === 'done' ? <EmptyState icon="star" title="Merci pour ton avis" description={`Il aide ${name} et les autres clients de BLADE.`}/>
      : <form className="blade-review-form" onSubmit={e => { e.preventDefault(); void send(); }}>
          <p>Comment s’est passé ton rendez-vous avec <strong>{name}</strong>{f.appointment_date ? ` le ${day(f.appointment_date)}` : ''}{f.service_name ? ` (${f.service_name})` : ''} ?</p>
          <div className="blade-review-stars" role="radiogroup" aria-label="Note sur 5">
            {[1, 2, 3, 4, 5].map(n => <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} sur 5`} className={n <= rating ? 'on' : ''} onClick={() => { setRating(n); setError(''); }}><Star size={32} aria-hidden="true"/></button>)}
          </div>
          <label className="blade-field"><span>Commentaire (facultatif)</span><textarea value={comment} maxLength={1000} rows={4} onChange={e => setComment(e.target.value)} placeholder="Ce que tu as aimé, la coupe, l’accueil…"/></label>
          {error && <p className="blade-error" role="alert">{error}</p>}
          <BladeButton variant="default" type="submit" disabled={state === 'busy'}>{state === 'busy' ? 'Envoi…' : 'Envoyer mon avis'}</BladeButton>
        </form>}
    <p className="blade-note"><Link className="blade-text-link" to="/blade">Retour à l’accueil</Link></p>
  </main></div>;
}
