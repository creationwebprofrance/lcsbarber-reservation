export type MediaSettings = { start?: number; end?: number; muted?: boolean; music?: string };
export type GalleryMedia = Record<string, MediaSettings>;
export const MAX_SECONDS = 60;
export const MAX_MEDIA = 12;

export function validSettings(value: unknown): value is MediaSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { start = 0, end, muted, music } = value as MediaSettings;
  return Object.keys(value).every(key => ['start', 'end', 'muted', 'music'].includes(key))
    && Number.isFinite(start) && start >= 0
    && (end === undefined || (Number.isFinite(end) && end > start
      && end - start <= MAX_SECONDS + Number.EPSILON * end))
    && (muted === undefined || typeof muted === 'boolean')
    && (music === undefined || (typeof music === 'string' && /^[a-z0-9-]{1,40}$/.test(music)));
}

export function clipBounds(duration: number, settings?: MediaSettings) {
  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const value = validSettings(settings) ? settings : {};
  const start = (value.start ?? 0) < length ? value.start ?? 0 : 0;
  return { start, end: Math.min(length, value.end ?? start + MAX_SECONDS) };
}

export type Clip = ReturnType<typeof clipBounds>;

export function moveBound(clip: Clip, side: keyof Clip, seconds: number, duration: number): Clip {
  // Millisecondes entières pour ne pas envoyer une durée légèrement supérieure à 60 s.
  const length = Math.floor(duration * 1000);
  const gap = Math.min(100, length);
  const pos = Math.round(seconds * 1000);
  const limit = MAX_SECONDS * 1000;
  if (side === 'start') {
    const start = Math.max(0, Math.min(pos, length - gap));
    const previousEnd = Math.round(clip.end * 1000);
    const end = Math.min(start + limit, length, previousEnd <= start ? length : Math.max(previousEnd, start + gap));
    return { start: start / 1000, end: end / 1000 };
  }
  const end = Math.max(gap, Math.min(length, pos));
  const previousStart = Math.round(clip.start * 1000);
  const start = Math.max(end - limit, 0, previousStart >= end ? 0 : Math.min(previousStart, end - gap));
  return { start: start / 1000, end: end / 1000 };
}

export function loopTarget(time: number, { start, end }: Clip) {
  return end > start && (time < start || time >= end) ? start : null;
}

export function gallerySettings(paths: string[], media: GalleryMedia): GalleryMedia {
  return Object.fromEntries(paths.filter(path => validSettings(media[path])).map(path => [path, media[path]]));
}

export async function uploadBatch<T>(files: T[], count: number, send: (file: T, index: number) => Promise<void>,
  refused: (file: T, error: unknown) => void) {
  let added = 0;
  for (const [index, file] of files.entries()) {
    if (count + added >= MAX_MEDIA) return { added, skipped: files.length - index };
    try {
      await send(file, index);
      added++;
    } catch (error) { refused(file, error); }
  }
  return { added, skipped: 0 };
}

