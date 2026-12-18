// Likes et commentaires d'une photo ou vidéo de la vitrine (lecture publique, action réservée aux comptes connectés).
import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Link } from 'react-router-dom';
import { Heart, MessageCircle, Send, Trash2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { notifyBlade, useSession } from './data';

type Comment = { id: string; author: string; body: string; created_at: string; can_delete: boolean; is_pro?: boolean };
type Social = { likes: number; liked: boolean; comments: Comment[] };
const db = supabase as unknown as SupabaseClient;
const when = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

export function MediaSocial({ providerId, path, back }: { providerId: string; path: string; back?: string }) {
  const { session } = useSession();
  const [data, setData] = useState<Social | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => db.rpc('blade_media_social', { p_provider: providerId, p_path: path })
    .then(({ data: d, error }) => setData(error || !d ? null : d as Social), () => setData(null)), [providerId, path]);
  useEffect(() => { void load(); }, [load, session?.user.id]);
  useEffect(() => {
    if (!open || !back) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [open, back]);
  const loginUrl = back ? '/blade/connexion?next=' + encodeURIComponent(back) : '/blade/connexion';
  if (!data) return null; // fonction absente ou média inconnu : rien à afficher.
  const signedIn = !!session;
  const toggleLike = async () => {
    if (!signedIn || busy) return;
    setBusy(true);
    const liked = !data.liked; setData({ ...data, liked, likes: data.likes + (liked ? 1 : -1) });
    const { error } = await db.rpc('blade_media_like', { p_provider: providerId, p_path: path, p_like: liked });
    setBusy(false);
    if (error) void load();
  };
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); const body = text.trim(); if (!body || busy) return;
    setBusy(true); setMsg('');
    const { data: id, error } = await db.rpc('blade_media_comment', { p_provider: providerId, p_path: path, p_body: body });
    setBusy(false);
    if (error) { setMsg(error.code === '54000' ? 'Trop de commentaires, réessaie plus tard.' : 'Commentaire non envoyé. Réessaie.'); return; }
    if (typeof id === 'string') void notifyBlade({ event: 'media_comment', comment_id: id }).catch(() => false);
    setText(''); void load();
  };
  const remove = async (id: string) => {
    if (!window.confirm('Supprimer ce commentaire ?')) return;
    const { error } = await db.rpc('blade_media_comment_delete', { p_id: id });
    if (error) setMsg('Suppression impossible. Réessaie.'); void load();
  };
  const login = <Link to={loginUrl} className="bl-social-login">Connecte-toi pour aimer et commenter</Link>;
  return <div className={`bl-social ${open ? 'is-open' : ''}`}>
    <div className="bl-social-actions">
      {signedIn
        ? <button type="button" className={`bl-social-btn ${data.liked ? 'is-liked' : ''}`} onClick={toggleLike} aria-pressed={data.liked} aria-label={data.liked ? 'Je n’aime plus' : 'J’aime'}><Heart size={26} aria-hidden="true" fill={data.liked ? 'currentColor' : 'none'} /><span>{data.likes}</span></button>
        : <Link to={loginUrl} className="bl-social-btn" aria-label="Connecte-toi pour aimer"><Heart size={26} aria-hidden="true" /><span>{data.likes}</span></Link>}
      <button type="button" className="bl-social-btn" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-label="Commentaires"><MessageCircle size={26} aria-hidden="true" /><span>{data.comments.length}</span></button>
    </div>
    {open && <section className="bl-social-panel" aria-label="Commentaires">
      {back && <button className="bl-comments-close" type="button" onClick={() => setOpen(false)}>Fermer</button>}
      <h3>Commentaires</h3>
      {data.comments.length ? <ul>{data.comments.map(c => <li key={c.id}>
        <p><strong>{c.author}</strong>{c.is_pro && <span className="bl-social-pro">Pro</span>} <small>{when(c.created_at)}</small></p>
        <p>{c.body}</p>
        {c.can_delete && <button type="button" className="bl-social-del" onClick={() => remove(c.id)} aria-label="Supprimer le commentaire"><Trash2 size={15} aria-hidden="true" /></button>}
      </li>)}</ul> : <p className="bl-social-empty">Sois le premier à commenter.</p>}
      {signedIn ? <form onSubmit={send}>
        <label className="sr-only" htmlFor="bl-social-input">Ton commentaire</label>
        <input id="bl-social-input" value={text} onChange={e => setText(e.target.value)} maxLength={500} placeholder="Ajoute un commentaire" />
        <button type="submit" disabled={busy || !text.trim()} aria-label="Envoyer"><Send size={18} aria-hidden="true" /></button>
      </form> : login}
      {signedIn && <p className="bl-social-note">Ton prénom sera visible avec ton commentaire.</p>}
      {msg && <p role="alert" className="bl-social-msg">{msg}</p>}
    </section>}
  </div>;
}
