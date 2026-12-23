// Instantané produit par la RPC. Les indicateurs désignent les champs absents.
export type MissingProfile = {
  logo: boolean; bio: boolean; city: boolean; zone: boolean; services: boolean; photos: number;
};

export function missingProfileLabels(m: MissingProfile): string[] {
  const labels: string[] = [];
  if (m.logo) labels.push('Logo ou photo de profil à ajouter');
  if (m.bio) labels.push('Bio à compléter');
  if (m.city) labels.push(m.zone
    ? 'Ville manquante — absent de la carte. Aucune zone renseignée.'
    : 'Ville manquante — absent de la carte malgré la zone renseignée');
  if (m.services) labels.push('Aucune prestation active avec un prix supérieur à 0 €');
  if (m.photos < 5) labels.push(`${m.photos} photo${m.photos > 1 ? 's' : ''} sur 5`);
  return labels;
}

export type ProfileStep = { title: string; why: string; path: string; action: string };

// Étapes détaillées de l'e-mail de relance : quoi faire, pourquoi, et où le faire.
export function missingProfileSteps(m: MissingProfile): ProfileStep[] {
  const steps: ProfileStep[] = [];
  if (m.logo) steps.push({ title: 'Ajoute ton logo ou une photo de toi', why: 'Il s’affiche sur ta fiche, dans la recherche et sur ton marqueur de la carte.', path: '/pro/personnalisation', action: 'Ajouter mon logo' });
  if (m.bio) steps.push({ title: 'Écris ta bio', why: 'Quelques lignes sur ton style, ton expérience et ta façon de travailler aident les clients à te choisir.', path: '/pro/personnalisation', action: 'Écrire ma bio' });
  if (m.city) steps.push({ title: 'Indique ta ville', why: 'Sans ville, tu n’as pas de marqueur sur la carte : les clients qui cherchent autour d’eux ne te voient pas.', path: '/pro/personnalisation', action: 'Indiquer ma ville' });
  if (m.services) steps.push({ title: 'Ajoute au moins une prestation avec son prix', why: 'Sans prestation active avec un prix, les clients ne peuvent pas réserver en ligne.', path: '/pro/prestations', action: 'Ajouter une prestation' });
  if (m.photos < 5) {
    const left = 5 - m.photos;
    steps.push({ title: `Ajoute encore ${left} photo${left > 1 ? 's' : ''} ou vidéo${left > 1 ? 's' : ''} de ton travail`, why: `Tu en as ${m.photos} sur 5. Tes réalisations sont ce que les clients regardent en premier.`, path: '/pro/personnalisation', action: 'Ajouter des photos' });
  }
  return steps;
}

/** Nouveautés à signaler dans la relance : agenda pas encore ouvert, niveau pas encore choisi. */
export function newFeatureSteps(todo: { agenda: boolean; level: boolean }): ProfileStep[] {
  const steps: ProfileStep[] = [];
  if (todo.agenda) steps.push({ title: 'Ouvre ton agenda', why: 'Indique tes jours et tes heures : les clients verront tes créneaux libres.', path: '/pro/agenda', action: 'Ouvrir mon agenda' });
  if (todo.level) steps.push({ title: 'Indique ton niveau', why: 'Débutant, intermédiaire ou confirmé : il s’affiche sur ton profil.', path: '/pro/profil', action: 'Choisir mon niveau' });
  return steps;
}
