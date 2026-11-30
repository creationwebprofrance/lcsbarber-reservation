// Profil pro obligatoire : tant que le logo, la présentation, une prestation et 5 réalisations
// (photos ou vidéos de la galerie) manquent, le pro ne voit que les pages utiles pour les remplir.
// La règle est vérifiée côté serveur (blade_profile_checklist), qui masque aussi le pro de la recherche.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Circle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { BladeButton, PageHeading } from './common';

export const GALLERY_NEEDED = 5;
export type ProfileChecklist = { logo: boolean; presentation: boolean; services: boolean; gallery: boolean; gallery_count: number; complete: boolean; exempt: boolean };
/** Pages ouvertes pendant que le profil est incomplet : de quoi le remplir, le compte, et l'agenda et les clients pour les rendez-vous déjà pris. */
export const CHECKLIST_PATHS = ['/blade/pro/personnalisation', '/blade/pro/prestations', '/blade/pro/profil', '/blade/pro/abonnement', '/blade/pro/agenda', '/blade/pro/clients'];

/** Checklist du pro connecté, relue à chaque changement de page. En cas d'erreur, rien n'est bloqué. */
export function useProfileChecklist(enabled: boolean, path: string): ProfileChecklist | null {
  const [data, setData] = useState<ProfileChecklist | null>(null);
  useEffect(() => {
    if (!enabled) { setData(null); return; }
    let alive = true;
    void Promise.resolve(supabase.rpc('blade_my_profile_checklist' as never)).then(({ data: d, error }) => { if (alive) setData(error || !d ? null : d as ProfileChecklist); }).catch(() => { if (alive) setData(null); });
    return () => { alive = false; };
  }, [enabled, path]);
  return data;
}

export function ProfileChecklistScreen({ c }: { c: ProfileChecklist }) {
  const items: { done: boolean; title: string; text: string; to: string; action: string }[] = [
    { done: c.logo, title: 'Ton logo ou ta photo', text: 'Il apparaît sur ton profil, dans la recherche et sur les cartes de fidélité.', to: '/blade/pro/personnalisation', action: 'Ajouter mon logo' },
    { done: c.presentation, title: 'Ta présentation', text: 'Quelques lignes sur toi et ta ville ou ta zone d’intervention.', to: '/blade/pro/personnalisation', action: 'Écrire ma présentation' },
    { done: c.services, title: 'Au moins une prestation', text: 'Avec son prix, pour que les clients puissent réserver.', to: '/blade/pro/prestations', action: 'Ajouter une prestation' },
    { done: c.gallery, title: `${GALLERY_NEEDED} photos ou vidéos de ton travail`, text: `Montre ce que tu fais : ${Math.min(c.gallery_count, GALLERY_NEEDED)}/${GALLERY_NEEDED} ajoutée${c.gallery_count > 1 ? 's' : ''}.`, to: '/blade/pro/personnalisation', action: 'Ajouter mes réalisations' },
  ];
  const left = items.filter(i => !i.done).length;
  return <div className="blade-checklist">
    <PageHeading title="Complète ton profil" description={`Encore ${left} étape${left > 1 ? 's' : ''} avant d’apparaître dans la recherche BLADE et d’accéder à tout ton espace pro.`}/>
    <ol className="blade-checklist-list">
      {items.map(i => <li key={i.title} className={i.done ? 'done' : ''}>
        <span className="blade-checklist-mark" aria-hidden="true">{i.done ? <Check size={18}/> : <Circle size={18}/>}</span>
        <div><strong>{i.title}</strong><p>{i.text}</p></div>
        {i.done ? <span className="blade-checklist-ok">Fait</span> : <BladeButton asChild><Link to={i.to}>{i.action}</Link></BladeButton>}
      </li>)}
    </ol>
  </div>;
}

/** Rappel affiché en haut des pages ouvertes tant que le profil est incomplet. */
export function ProfileChecklistBanner({ c }: { c: ProfileChecklist }) {
  const left = [c.logo, c.presentation, c.services, c.gallery].filter(x => !x).length;
  return <p className="blade-checklist-banner" role="status">Profil à compléter : encore {left} étape{left > 1 ? 's' : ''}. <Link className="blade-text-link" to="/blade/pro">Voir ce qu’il manque</Link></p>;
}
