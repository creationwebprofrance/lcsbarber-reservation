import { addDaysIso, parisClock, parisInstant } from '../../supabase/functions/_shared/blade-booking-rules';

export const DURATIONS = {
  '1': '1 mois', '3': '3 mois', '6': '6 mois', '12': '1 an', unlimited: 'Sans limite', date: 'Date précise',
};
export type Duration = keyof typeof DURATIONS;
export const stripeFirst = (status: string) => ['trialing', 'active', 'past_due'].includes(status);
export const firstOfferDate = (now: Date) => addDaysIso(parisClock(now).date, 1);

/** Mois calendaires à partir d’aujourd’hui à Paris, plafonnés au dernier jour du mois cible. */
export function compUntil(duration: Duration, date: string, now: Date): string | null {
  if (duration === 'unlimited') return null;
  const today = parisClock(now).date;
  let end = date;
  if (duration === 'date') {
    const instant = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= today || !Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) {
      throw new Error('Choisis une date après aujourd’hui, heure de Paris.');
    }
  } else {
    const [year, month, day] = today.split('-').map(Number);
    const last = new Date(Date.UTC(year, month + Number(duration), 0));
    last.setUTCDate(Math.min(day, last.getUTCDate()));
    end = last.toISOString().slice(0, 10);
  }
  return new Date(parisInstant(end, '23:59').getTime() + 59_999).toISOString();
}

export function compLabel(planName: string, until: string | null) {
  if (!until) return `${planName} offert sans limite de date`;
  const day = new Date(until).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long' });
  return `${planName} offert jusqu’au ${day}`;
}
