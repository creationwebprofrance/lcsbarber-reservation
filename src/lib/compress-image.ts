/** Taille maximale (côté le plus long) selon l'usage de la photo. */
export const MAX_SIDE = { logo: 800, cover: 2000, gallery: 2000 } as const;

/** Dimensions réduites en gardant les proportions ; jamais agrandies. */
export function fitWithin(width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));

/**
 * Compresse une photo dans le navigateur avant l'envoi (WebP, sinon JPEG).
 * Le fichier d'origine est gardé s'il est déjà plus léger ou si la compression échoue.
 */
export async function compressImage(file: File, kind: keyof typeof MAX_SIDE): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || typeof createImageBitmap !== 'function') return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const { width, height } = fitWithin(bitmap.width, bitmap.height, MAX_SIDE[kind]);
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bitmap.close(); return file; }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    let blob = await toBlob(canvas, 'image/webp', 0.82);
    // Certains navigateurs ne savent pas encoder le WebP : JPEG pour les photos, PNG gardé pour un logo transparent.
    if (!blob || blob.type !== 'image/webp') blob = kind === 'logo' && file.type === 'image/png' ? null : await toBlob(canvas, 'image/jpeg', 0.85);
    if (!blob || blob.size >= file.size) return file;
    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.' + ext, { type: blob.type, lastModified: Date.now() });
  } catch {
    return file;
  }
}
