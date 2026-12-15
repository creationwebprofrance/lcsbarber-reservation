// Après une mise en ligne, un onglet ouvert avant cherche d'anciens fichiers de page qui n'existent plus.
// On recharge alors la page une seule fois (garde en sessionStorage) pour récupérer la nouvelle version.
const KEY = 'blade-chunk-reload';

export async function retryImport<T>(load: () => Promise<T>, check: (m: T) => boolean = m => m != null): Promise<T> {
  try {
    const m = await load();
    if (!check(m)) throw new Error('Module de page introuvable');
    sessionStorage.removeItem(KEY);
    return m;
  } catch (e) {
    if (typeof window !== 'undefined' && !sessionStorage.getItem(KEY)) {
      sessionStorage.setItem(KEY, '1');
      window.location.reload();
      return new Promise<T>(() => {});
    }
    throw e;
  }
}
