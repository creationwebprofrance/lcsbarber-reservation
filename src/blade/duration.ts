export type DurationFields = { heures: string; minutes: string };

const pad = (n: number) => String(n).padStart(2, '0');

export function fmtDuration(min: number) {
  if (min < 60) return `${min}\u00a0min`;
  const rest = min % 60;
  return `${Math.floor(min / 60)}\u00a0h${rest ? '\u00a0' + pad(rest) : ''}`;
}

export function splitDuration(total: number | null | undefined): DurationFields {
  if (total == null) return { heures: '', minutes: '' };
  return { heures: String(Math.floor(total / 60)), minutes: String(total % 60) };
}

// Une chaîne vide conserve la durée par défaut. null signale une saisie invalide.
export function totalMinutes({ heures, minutes }: DurationFields): string | null {
  if (!heures && !minutes) return '';
  if (!/^\d*$/.test(heures) || !/^\d*$/.test(minutes) || Number(minutes) > 59) return null;
  const total = Number(heures) * 60 + Number(minutes);
  return Number.isSafeInteger(total) ? String(total) : null;
}

export function endTime(time: string, minutes: number) {
  const [h, m] = time.split(':').map(Number);
  const end = (h * 60 + m + minutes) % 1440;
  return `${pad(Math.floor(end / 60))}:${pad(end % 60)}`;
}
