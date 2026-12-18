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
