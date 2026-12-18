import type { Mode } from '../../supabase/functions/_shared/blade-booking-rules';
import type { LogoStyle } from './customization-model';
import { matchesTrade, type Trade } from './trades-model';

export type PublicProvider = {
  provider_id: string; name: string; city: string | null; zone: string | null;
  home: boolean; near: boolean; trades: string[]; photo_path: string | null; logo_style?: LogoStyle | null;
  latitude: number | null; longitude: number | null; complete?: boolean; bookable?: boolean;
};

export function filterProviders(rows: PublicProvider[], trade: Trade | null, mode: Mode) {
  const matching = rows.filter(p => matchesTrade(p.trades, trade));
  return { hasTrade: matching.length > 0, results: matching.filter(p => mode === 'deplacement' ? p.home : p.near) };
}

export const profileBadge = (complete?: boolean) => complete === false ? 'Profil incomplet' : null;
export const canBook = (page: { complete?: boolean; bookable?: boolean; services: { price: number }[] }) =>
  page.complete !== false || (page.bookable !== false && page.services.some(s => s.price > 0));

export function markerLocation({ city, latitude, longitude }: Pick<PublicProvider, 'city' | 'latitude' | 'longitude'>) {
  const town = city?.trim();
  if (!town) return null;
  if (typeof latitude === 'number' && Math.abs(latitude) <= 90 && typeof longitude === 'number' && Math.abs(longitude) <= 180)
    return { point: { lat: latitude, lng: longitude }, town };
  // Seul le nom de commune (éventuellement avec code postal) part au géocodeur.
  if (!/^(?:\d{5} )?[\p{L} .’'()-]+(?: \d{5})?$/u.test(town)) return null;
  return { point: null, town };
}
