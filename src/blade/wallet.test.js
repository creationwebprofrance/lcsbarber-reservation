import { describe, expect, test } from 'bun:test';
import { walletIds, walletColor, rewardText, loyaltyClass, loyaltyObject, loyaltyObjectState, saveClaims, importServiceKey, signJwt, issuerOk, walletState } from '../../supabase/functions/_shared/blade-wallet.ts';

const card = {
  id: '11111111-2222-3333-4444-555555555555', code: 'a'.repeat(64), points: 12, client_name: 'Éloïse', provider_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', provider_name: 'Studio Démo', accent_color: '#2E1F16',
  program: { active: true, name: 'Carte fidélité', kind: 'visits', points_per_visit: 1, points_per_euro: 1, rewards: [{ id: 'a', label: 'Shampoing', points: 5 }, { id: 'b', label: 'Coupe offerte', points: 10 }, { id: 'c', label: 'Soin', points: 20 }] },
};
const ISSUER = '3388000000012345678';
const ORIGIN = 'https://blade-hairstyle.com';

describe('Carte de fidélité dans Google Wallet', () => {
  test('identifiants stables, une classe par pro et un objet par carte, sans le code de la carte', () => {
    const ids = walletIds(ISSUER, card);
    expect(ids.classId).toBe(`${ISSUER}.blade_p_aaaaaaaabbbbccccddddeeeeeeeeeeee`);
    expect(ids.objectId).toBe(`${ISSUER}.blade_c_11111111222233334444555555555555`);
    expect(ids.objectId).not.toContain(card.code);
    expect(issuerOk(ISSUER)).toBe(true);
    expect(issuerOk('abc')).toBe(false);
  });
  test('couleur valide, sinon couleur BLADE', () => {
    expect(walletColor('#2E1F16')).toBe('#2e1f16');
    expect(walletColor('red')).toBe('#2e1f16');
    expect(walletColor(null)).toBe('#2e1f16');
  });
  test('texte des récompenses : disponibles et prochaine', () => {
    expect(rewardText(12, card.program.rewards)).toBe('Disponible : Shampoing, Coupe offerte. Encore 8 points pour « Soin ».');
    expect(rewardText(1, card.program.rewards)).toBe('Encore 4 points pour « Shampoing ».');
    expect(rewardText(25, card.program.rewards)).toBe('Disponible : Shampoing, Coupe offerte, Soin.');
    expect(rewardText(0, [])).toContain('QR code');
  });
  test('objet : solde, QR vers l’espace pro, état suivant le programme', () => {
    const o = loyaltyObject(ISSUER, card, ORIGIN);
    expect(o.loyaltyPoints.balance.int).toBe(12);
    expect(o.barcode).toEqual({ type: 'QR_CODE', value: `${ORIGIN}/blade/pro/fidelite?carte=${card.code}`, alternateText: '' });
    expect(o.state).toBe('ACTIVE');
    expect(loyaltyObjectState({ ...card, program: { ...card.program, active: false } }).state).toBe('INACTIVE');
    expect(JSON.stringify(o)).not.toContain('@');
    const k = loyaltyClass(ISSUER, card, ORIGIN);
    expect(k.programLogo.sourceUri.uri).toBe(`${ORIGIN}/blade/icon-512.png`);
    expect(k.issuerName).toBe('Studio Démo');
  });
  test('JWT « Ajouter à Google Wallet » signé en RS256 et vérifiable', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
    const claims = saveClaims('wallet@projet.iam.gserviceaccount.com', ISSUER, card, ORIGIN, 1_800_000_000);
    expect(claims).toMatchObject({ aud: 'google', typ: 'savetowallet', origins: [ORIGIN] });
    const jwt = await signJwt(claims, await importServiceKey(pem.replace(/\n/g, '\\n')));
    const [h, b, s] = jwt.split('.');
    const dec = x => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(dec(h)))).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(new TextDecoder().decode(dec(b))).payload.loyaltyObjects[0].loyaltyPoints.balance.int).toBe(12);
    expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, dec(s), new TextEncoder().encode(`${h}.${b}`))).toBe(true);
  });
  test('état Wallet : pause du programme et pro qui n’est plus actif', () => {
    expect(walletState(true, true)).toBe('ACTIVE');
    expect(walletState(true, false)).toBe('INACTIVE');
    expect(walletState(false, true)).toBe('EXPIRED');
    expect(loyaltyObjectState(card, 'EXPIRED').state).toBe('EXPIRED');
    expect(loyaltyObjectState({ points: 3, program: card.program }).loyaltyPoints.balance.int).toBe(3);
  });
});
