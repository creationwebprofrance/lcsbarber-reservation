// Carte de fidélité BLADE dans Google Wallet : construction de la classe (une par pro),
// de l'objet (un par carte) et du JWT « Ajouter à Google Wallet ». Logique pure, sans
// appel réseau, partagée par la fonction blade-wallet et les tests.
//
// Identifiants : <issuer>.blade_p_<id pro> et <issuer>.blade_c_<id carte> (uuid sans tirets).
// Le code de carte (64 hex, lien au porteur) n'apparaît que dans le QR et le lien de l'objet,
// visibles seulement dans le Wallet du client qui a ajouté sa propre carte.

export type WalletReward = { id: string; label: string; points: number };
export type WalletCard = {
  id: string; code: string; points: number; client_name: string; provider_id: string; provider_name: string;
  accent_color: string | null;
  program: { active: boolean; name: string; kind: 'visits' | 'euros'; points_per_visit: number; points_per_euro: number; rewards: WalletReward[] | null };
};

export const GOOGLE_SAVE_URL = 'https://pay.google.com/gp/v/save/';
export const GOOGLE_API = 'https://walletobjects.googleapis.com/walletobjects/v1';
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/wallet_object.issuer';

const compact = (uuid: string) => uuid.replace(/[^0-9a-zA-Z]/g, '');
export const issuerOk = (issuer: string) => /^\d{10,25}$/.test(issuer);
export const walletIds = (issuer: string, card: Pick<WalletCard, 'id' | 'provider_id'>) => ({
  classId: `${issuer}.blade_p_${compact(card.provider_id)}`,
  objectId: `${issuer}.blade_c_${compact(card.id)}`,
});

/** Couleur de fond acceptée par Google (#rrggbb), sinon la couleur BLADE. */
export const walletColor = (c: string | null | undefined) => /^#[0-9a-f]{6}$/i.test(c ?? '') ? c!.toLowerCase() : '#2e1f16';
const clip = (s: string, n: number) => (s ?? '').trim().slice(0, n) || '—';
const pts = (n: number) => `${n} point${Math.abs(n) > 1 ? 's' : ''}`;

/** Phrase de progression affichée dans le Wallet. */
export function rewardText(points: number, rewards: WalletReward[] | null): string {
  const list = [...(rewards ?? [])].filter(r => r.points > 0).sort((a, b) => a.points - b.points);
  if (!list.length) return 'Montre ce QR code à chaque passage pour gagner des points.';
  const ready = list.filter(r => points >= r.points);
  const next = list.find(r => r.points > points);
  const parts: string[] = [];
  if (ready.length) parts.push(`Disponible : ${ready.map(r => r.label).join(', ')}.`);
  if (next) parts.push(`Encore ${pts(next.points - points)} pour « ${next.label} ».`);
  return parts.join(' ');
}

export const earnText = (p: WalletCard['program']) =>
  p.kind === 'visits' ? `${pts(p.points_per_visit)} par visite` : `${Number(p.points_per_euro).toLocaleString('fr-FR')} point${Number(p.points_per_euro) > 1 ? 's' : ''} par euro dépensé`;

export function loyaltyClass(issuer: string, card: WalletCard, origin: string) {
  return {
    id: walletIds(issuer, card).classId,
    issuerName: clip(card.provider_name, 60),
    programName: clip(card.program.name, 60),
    programLogo: { sourceUri: { uri: `${origin}/blade/icon-512.png` }, contentDescription: { defaultValue: { language: 'fr', value: 'BLADE' } } },
    hexBackgroundColor: walletColor(card.accent_color),
    countryCode: 'FR',
    reviewStatus: 'UNDER_REVIEW',
  };
}

export type WalletState = 'ACTIVE' | 'INACTIVE' | 'EXPIRED';
/** État Wallet : carte active, programme en pause (INACTIVE) ou pro qui n'est plus actif sur BLADE (EXPIRED). */
export const walletState = (providerActive: boolean, programActive: boolean): WalletState => !providerActive ? 'EXPIRED' : programActive ? 'ACTIVE' : 'INACTIVE';

/** Champs de l'objet qui changent avec le solde : utilisés à la création et à chaque mise à jour. */
export function loyaltyObjectState(card: Pick<WalletCard, 'points' | 'program'>, state: WalletState = walletState(true, card.program.active)) {
  return {
    state,
    loyaltyPoints: { label: 'Points', balance: { int: card.points } },
    textModulesData: [
      { id: 'next', header: 'Récompenses', body: clip(rewardText(card.points, card.program.rewards), 500) },
      { id: 'earn', header: 'Comment gagner des points', body: clip(earnText(card.program), 200) },
    ],
  };
}

export function loyaltyObject(issuer: string, card: WalletCard, origin: string) {
  const { classId, objectId } = walletIds(issuer, card);
  return {
    id: objectId, classId,
    accountName: clip(card.client_name, 60),
    barcode: { type: 'QR_CODE', value: `${origin}/blade/pro/fidelite?carte=${card.code}`, alternateText: '' },
    linksModuleData: { uris: [{ id: 'card', uri: `${origin}/blade/fidelite/${card.code}`, description: 'Voir ma carte BLADE' }] },
    ...loyaltyObjectState(card),
  };
}

/** Contenu du JWT « Ajouter à Google Wallet » (signé ensuite avec la clé du compte de service). */
export function saveClaims(serviceEmail: string, issuer: string, card: WalletCard, origin: string, now = Math.floor(Date.now() / 1000)) {
  return {
    iss: serviceEmail, aud: 'google', typ: 'savetowallet', iat: now,
    origins: [origin],
    payload: { loyaltyClasses: [loyaltyClass(issuer, card, origin)], loyaltyObjects: [loyaltyObject(issuer, card, origin)] },
  };
}

// ---- Signature RS256 (WebCrypto, disponible dans Deno et Bun) ----
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

export async function importServiceKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(body), c => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

export async function signJwt(claims: Record<string, unknown>, key: CryptoKey): Promise<string> {
  const head = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64urlText(JSON.stringify(claims));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}
