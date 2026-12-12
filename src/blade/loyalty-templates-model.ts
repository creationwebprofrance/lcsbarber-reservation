// Modèles de carte de fidélité : apparence (design) et programmes prêts à l'emploi.
// La liste des designs doit rester identique à la contrainte SQL blade_loyalty_programs_design_check.
import { shortId, type Reward } from './customization-model';

export const CARD_DESIGNS = ['signature', 'ebene', 'creme', 'cuir', 'marbre', 'noyer', 'beton'] as const;
export type CardDesign = typeof CARD_DESIGNS[number];

export type DesignInfo = { key: CardDesign; label: string; hint: string; light: boolean; texture?: string };

/** light : fond clair, donc texte foncé et logo BLADE noir. texture : image de fond sous public/blade/cartes. */
export const DESIGNS: Record<CardDesign, DesignInfo> = {
  signature: { key: 'signature', label: 'Signature', hint: 'La couleur de ton profil', light: false },
  ebene: { key: 'ebene', label: 'Ébène', hint: 'Noir profond, détails dorés', light: false },
  creme: { key: 'creme', label: 'Crème', hint: 'Papier clair, encre foncée', light: true },
  cuir: { key: 'cuir', label: 'Cuir', hint: 'Cuir cognac', light: false, texture: '/blade/cartes/cuir.webp' },
  marbre: { key: 'marbre', label: 'Marbre', hint: 'Marbre noir veiné', light: false, texture: '/blade/cartes/marbre.webp' },
  noyer: { key: 'noyer', label: 'Noyer', hint: 'Bois de noyer huilé', light: false, texture: '/blade/cartes/noyer.webp' },
  beton: { key: 'beton', label: 'Béton', hint: 'Béton ciré gris', light: false, texture: '/blade/cartes/beton.webp' },
};

/** Valeur inconnue ou absente (ancienne carte, serveur pas encore migré) : design Signature. */
export const designOf = (v: unknown): CardDesign => (CARD_DESIGNS as readonly string[]).includes(v as string) ? v as CardDesign : 'signature';

export type ProgramTemplate = {
  key: string; label: string; summary: string;
  name: string; kind: 'visits' | 'euros'; points_per_visit: number; points_per_euro: number;
  rewards: { label: string; points: number }[]; design: CardDesign;
};

/** Programmes types : ils remplissent le formulaire, le prestataire ajuste puis enregistre. */
export const PROGRAM_TEMPLATES: ProgramTemplate[] = [
  { key: 'tampons10', label: '10 passages = 1 coupe', summary: 'Un tampon par visite, la 10e coupe offerte', name: 'Carte fidélité', kind: 'visits', points_per_visit: 1, points_per_euro: 1,
    rewards: [{ label: 'Coupe offerte', points: 10 }], design: 'signature' },
  { key: 'tampons6', label: 'Carte courte', summary: 'Barbe offerte au 6e passage, coupe au 12e', name: 'Carte du salon', kind: 'visits', points_per_visit: 1, points_per_euro: 1,
    rewards: [{ label: 'Barbe offerte', points: 6 }, { label: 'Coupe offerte', points: 12 }], design: 'cuir' },
  { key: 'euros', label: 'Points par euro', summary: '1 point par euro, remise à 100 et 200 points', name: 'Carte privilège', kind: 'euros', points_per_visit: 1, points_per_euro: 1,
    rewards: [{ label: '10 € de remise', points: 100 }, { label: 'Soin offert', points: 200 }], design: 'marbre' },
  { key: 'paliers', label: 'Paliers', summary: 'Trois récompenses de plus en plus belles', name: 'Club fidélité', kind: 'visits', points_per_visit: 1, points_per_euro: 1,
    rewards: [{ label: 'Produit coiffant offert', points: 5 }, { label: 'Barbe offerte', points: 8 }, { label: 'Coupe et barbe offertes', points: 15 }], design: 'ebene' },
];

/** Récompenses d'un modèle avec de nouveaux identifiants (format accepté par le serveur : [a-z0-9-]). */
export const templateRewards = (t: ProgramTemplate): Reward[] => t.rewards.map(r => ({ id: shortId('r'), label: r.label, points: r.points }));
