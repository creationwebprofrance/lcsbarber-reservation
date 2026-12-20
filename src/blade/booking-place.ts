import { DOMICILE_OFFERS, serviceDuration, type Mode } from '../../supabase/functions/_shared/blade-booking-rules';
import type { Service } from './data';

export function bookingPlace(value: string | null, modes: Mode[]): Mode | null {
  return modes.find(mode => mode === value) ?? null;
}

export function servicePrice(service: Pick<Service, 'name' | 'price'>, isLcs: boolean, mode: Mode | null) {
  if (mode === 'domicile' && isLcs) return DOMICILE_OFFERS[service.name]?.price ?? null;
  return service.price;
}

export function durationLabel(service: Service, mode: Mode | null) {
  const minutes = serviceDuration(service, mode);
  const onSite = serviceDuration(service, 'domicile');
  return !mode && minutes !== onSite ? `${minutes} min · sur place ${onSite} min` : `${minutes} min`;
}
