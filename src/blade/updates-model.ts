export { splitAnnouncement } from '../../supabase/functions/_shared/blade-announcement.ts';

export type ProUpdate = { id: string; date: string; title: string; text: string; path: string };

export const PRO_UPDATES: ProUpdate[] = [
  { id: 'duree-heures-minutes', date: '2026-12-24', title: 'Saisis tes durées en heures et minutes', text: 'Indique par exemple 1 h 30 pour une prestation. Tes clients voient l’heure de fin prévue quand ils réservent.', path: '/blade/pro/prestations' },
  { id: 'prix-texte', date: '2026-12-24', title: 'Personnalise le prix de tes prestations', text: 'Indique « À partir de 30 € », « 30 à 50 € » ou « Sur devis ». Vérifie le montant retenu pour le total et l’acompte avant d’enregistrer.', path: '/blade/pro/prestations' },
  { id: 'plusieurs-rdv', date: '2026-12-23', title: 'Tes clients réservent plusieurs rendez-vous d’un coup', text: 'Un client peut maintenant réserver jusqu’à 5 rendez-vous en une seule fois, pour lui ou pour ses proches.', path: '/blade/pro/agenda' },
  { id: 'agenda-modifier', date: '2026-12-23', title: 'Modifie tout dans ton agenda', text: 'Touche une disponibilité, une indisponibilité ou un rendez-vous pour changer l’heure, la date ou les détails.', path: '/blade/pro/agenda' },
  { id: 'agenda-24h', date: '2026-12-23', title: 'Un agenda sur toute la journée', text: 'Ton agenda affiche maintenant toutes les heures, de 00h à 00h. Touche une case pour ajouter une disponibilité, une indisponibilité ou un rendez-vous.', path: '/blade/pro/agenda' },
  { id: 'partage-profil', date: '2026-12-23', title: 'Partage ton profil en un geste', text: 'Copie le lien de ton profil depuis ton accueil et mets-le dans ta bio Instagram ou envoie-le à tes clients.', path: '/blade/pro' },
  { id: 'niveau', date: '2026-12-23', title: 'Indique ton niveau', text: 'Débutant, intermédiaire ou confirmé : choisis ton niveau, il s’affiche sur ton profil et dans la recherche.', path: '/blade/pro/profil' },
  { id: 'durees', date: '2026-12-23', title: 'Change la durée de tes prestations', text: 'Modifie le temps d’une coupe directement dans la liste de tes prestations.', path: '/blade/pro/prestations' },
  { id: 'categories', date: '2026-12-23', title: 'Range tes prestations par catégorie', text: 'Crée tes catégories et copie le lien direct de chacune pour tes clients.', path: '/blade/pro/prestations' },
  { id: 'localisation', date: '2026-12-23', title: 'Une position plus juste sur la carte', text: 'Saisis ton code postal et choisis ta commune pour être bien placé sur la carte.', path: '/blade/pro/profil' },
];

export function freshUpdates(updates: ProUpdate[], lastAnnouncementAt: string | null) {
  return updates.filter(update => !lastAnnouncementAt || update.date >= lastAnnouncementAt.slice(0, 10));
}

export function suggestAnnouncement(updates: ProUpdate[]): { title: string; body: string } {
  if (!updates.length) return { title: '', body: '' };
  const shorten = (text: string, limit: number) => text.length <= limit ? text
    : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
  let body = 'Voici ce qui change dans ton espace pro.';
  let count = 0;
  for (const update of updates) {
    const heading = `\n\n• ${shorten(update.title, 120)}\n`;
    const address = `\nhttps://blade-hairstyle.com${update.path}`;
    const space = 3000 - body.length - heading.length - address.length;
    // Garde les liens entiers et compte seulement les blocs inclus.
    if (space < 1 || (count > 0 && update.text.length > space)) break;
    body += heading + shorten(update.text, space) + address;
    count++;
  }
  const title = count <= 1 ? shorten(updates[0].title, 120) : `Du nouveau sur BLADE : ${count} nouveautés pour toi`;
  return { title, body };
}
