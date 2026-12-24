import { fmtDuration } from './duration';
import { priceText } from './price-label';
import { DOMICILE_OFFERS, serviceDuration, type Mode } from '../../supabase/functions/_shared/blade-booking-rules';
import type { BookingQuote, Service } from './data';

export type CartItem = {
  service: Service; mode: Mode; date: string; time: string; address: string; person: string;
  duration: number; estimate: BookingQuote;
};

// Seuls les choix du client sont envoyés.
export function bookingRequest(cart: CartItem[]) {
  if (!cart.length || cart.length > 5) throw new Error('Choisis entre 1 et 5 rendez-vous.');
  const items = cart.map(({ service, mode, date, time, address, person }) => ({
    service_id: service.id, mode, date, time,
    ...(mode === 'deplacement' ? { address: address.trim() } : {}),
    ...(person.trim() ? { person: person.trim() } : {}),
  }));
  return items.length === 1 ? { action: 'create', ...items[0] } : { action: 'create_many', items };
}

export function bookingPlace(value: string | null, modes: Mode[]): Mode | null {
  return modes.find(mode => mode === value) ?? null;
}

export function servicePrice(service: Pick<Service, 'name' | 'price'>, isLcs: boolean, mode: Mode | null) {
  if (mode === 'domicile' && isLcs) return DOMICILE_OFFERS[service.name]?.price ?? null;
  return service.price;
}

export function servicePriceText(service: Service, isLcs: boolean, mode: Mode | null) {
  const price = servicePrice(service, isLcs, mode);
  if (price === null) return null;
  return priceText(isLcs && mode === 'domicile' ? { price } : service);
}

export function durationLabel(service: Service, mode: Mode | null) {
  const minutes = serviceDuration(service, mode);
  const onSite = serviceDuration(service, 'domicile');
  return !mode && minutes !== onSite ? `${fmtDuration(minutes)} · sur place ${fmtDuration(onSite)}` : fmtDuration(minutes);
}
