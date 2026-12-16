import type { Mode } from '../../supabase/functions/_shared/blade-booking-rules';

// « domicile » désigne le domicile du pro, « deplacement » celui du client.
export const travels = (modes: readonly Mode[]) => modes.includes('deplacement');
export const receives = (modes: readonly Mode[]) => modes.includes('domicile');
export const fixedMode = (modes: readonly Mode[]) => modes.length === 1 ? modes[0] : null;
export const searchMode = (place: string): Mode => place === 'Près de vous' ? 'domicile' : 'deplacement';

export const clientLinks = [
  { path: '/blade/client', label: 'Recherche', icon: 'search' },
  { path: '/blade/client/rendez-vous', label: 'Rendez-vous', icon: 'calendar' },
  { path: '/blade/client/fidelite', label: 'Fidélité', icon: 'gift' },
  { path: '/blade/client/messages', label: 'Messages', icon: 'message' },
  { path: '/blade/client/profil', label: 'Profil', icon: 'user' },
] as const;
/** Salons : fonctionnalité en développement (branche dev/salon-barbers), masquée dans l'application. Les liens publics déjà partagés restent valides. */
export const SALONS_VISIBLE = false;
type DatedBooking = { status: string; appointment_date: string };
export function pendingBookings<T extends DatedBooking>(bookings: readonly T[], today: string) {
  return bookings.filter(b => b.status === 'pending' && b.appointment_date >= today);
}

export const normalizedEmail = (email: string) => email.trim().toLowerCase();

// Avant la migration, les demandes n'ont pas encore de statut.
export function openRequests<T extends { client_email: string; requested_date: string; requested_time: string; status?: string }>(
  requests: readonly T[], bookings: readonly (DatedBooking & { client_email: string; appointment_time: string })[],
) {
  const key = (email: string, date: string, time: string) => `${date} ${time.slice(0, 5)} ${normalizedEmail(email)}`;
  const handled = new Set(bookings.filter(b => b.status !== 'cancelled')
    .map(b => key(b.client_email, b.appointment_date, b.appointment_time)));
  return requests.filter(r => (r.status == null || r.status === 'open' || r.status === 'completed')
    && !handled.has(key(r.client_email, r.requested_date, r.requested_time)));
}

export function pendingCount(slotCount: number, bookings: readonly DatedBooking[], today: string) {
  return slotCount + pendingBookings(bookings, today).length;
}

export type ProNavItem = { path?: string; label: string; icon: string; hidden?: boolean; children?: { path: string; label: string }[] };
export function proNavFor(nav: ProNavItem[], modes: readonly Mode[], isSuperadmin: boolean) {
  // La simulation chiffre aussi les prestations sur place.
  return isSuperadmin || travels(modes) ? nav : nav.filter(item => item.path !== '/blade/pro/vehicule');
}
export const proNav: ProNavItem[] = [
  { path: '/blade/pro', label: 'Dashboard', icon: 'chart' },
  { path: '/blade/pro/prix', label: 'Prix', icon: 'coins' },
  { path: '/blade/pro/simulation', label: 'Simulation', icon: 'calculator' },
  { path: '/blade/pro/clients', label: 'Clients', icon: 'users' },
  { path: '/blade/pro/emails', label: 'Emails', icon: 'message' },
  { path: '/blade/pro/relances', label: 'Relances', icon: 'bell' },
  { path: '/blade/pro/prestations', label: 'Prestations', icon: 'scissors' },
  { path: '/blade/pro/agenda', label: 'Agenda', icon: 'calendar' },
  { path: '/blade/pro/salon', label: 'Mon salon', icon: 'pin', hidden: !SALONS_VISIBLE },
  { path: '/blade/pro/paiements', label: 'Paiements', icon: 'card' },
  { path: '/blade/pro/fidelite', label: 'Fidélité', icon: 'gift' },
  { path: '/blade/pro/boutique', label: 'Boutique (bientôt)', icon: 'shop' },
  { path: '/blade/pro/personnalisation', label: 'Personnalisation', icon: 'palette' },
  { path: '/blade/pro/vehicule', label: 'Mon véhicule', icon: 'car' },
  { path: '/blade/pro/chat', label: 'Chat coiffeurs', icon: 'message' },
];
export const proSecondaryLinks: {path:string;label:string;icon:string}[] = [{path:'/blade/pro/messages',label:'Messages',icon:'message'},{path:'/blade/pro/abonnement',label:'Abonnement',icon:'card'}];
export const proLinks = proNav.flatMap(item => item.path ? [{ path:item.path,label:item.label,icon:item.icon }] : []);
export const bladeRoutes = [...clientLinks.map(x => x.path), '/blade/client/demande/:id', '/blade/client/profil-professionnel', '/blade/client/reserver', '/blade/client/recapitulatif', '/blade/client/confirmation', ...proLinks.map(x => x.path), ...proSecondaryLinks.map(x=>x.path)];
export function isBladePath(path: string) { return path === '/blade' || path.startsWith('/blade/'); }
/** The site root opens BLADE; the former LCS Barber home lives at LCS_HOME. */
export const LCS_HOME = '/lcsbarber';
export function entryPath(path: string) { return path === '/' ? '/blade' : path; }
export function validateLocalValue(value: string, kind: string) {
  if (!value.trim()) return '';
  if (kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Renseignez une adresse e-mail valide.';
  if (kind === 'number' && (!Number.isFinite(Number(value)) || Number(value) < 0)) return 'Renseignez un nombre positif ou nul.';
  return '';
}
export function monthCells(date: Date) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const count = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => i >= offset && i < offset + count ? i - offset + 1 : null);
}
