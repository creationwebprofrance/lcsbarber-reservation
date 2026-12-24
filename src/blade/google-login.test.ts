// @ts-ignore Les types de Bun ne font pas partie de l’application web.
import { expect, test } from 'bun:test';
import { googleAuthUrl, internalPath, readGoogleReturn, sha256, takePending, GOOGLE_CLIENT_ID } from './google-login';

const now = 1_800_000_000_000;
const stored = (over = {}) => JSON.stringify({ state: 's1', nonce: 'n1', next: '/blade/connexion?espace=pro', at: now - 1000, ...over });

test('l’adresse Google revient sur blade-hairstyle.com, sans Supabase', async () => {
  const hashed = await sha256('abc');
  expect(hashed).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const url = new URL(googleAuthUrl('s1', hashed));
  expect(url.origin).toBe('https://accounts.google.com');
  expect(url.href).not.toContain('supabase');
  expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: GOOGLE_CLIENT_ID, redirect_uri: 'https://blade-hairstyle.com/connexion-google',
    response_type: 'id_token', scope: 'openid email profile', nonce: hashed, state: 's1' });
});

test('retour valide : jeton, nonce d’origine et page demandée', () => {
  expect(readGoogleReturn('#state=s1&id_token=jwt', stored(), now)).toEqual({ token: 'jwt', nonce: 'n1', next: '/blade/connexion?espace=pro' });
});

test('refus : autre demande, demande absente, illisible, périmée, future ou sans jeton', () => {
  const bad = (hash: string, s: string | null) => expect(readGoogleReturn(hash, s, now)).toMatchObject({ error: 'invalid' });
  bad('#state=autre&id_token=jwt', stored());
  bad('#id_token=jwt', stored());
  bad('#id_token=jwt', stored({ state: '' }));
  bad('#state=s1&id_token=jwt', null);
  bad('#state=s1&id_token=jwt', '{');
  bad('#state=s1&id_token=jwt', stored({ at: now - 15 * 60_000 }));
  bad('#state=s1&id_token=jwt', stored({ at: now + 1000 }));
  bad('#state=s1&id_token=jwt', stored({ at: undefined }));
  bad('#state=s1', stored());
});

test('annulation par la personne', () => {
  expect(readGoogleReturn('#state=s1&error=access_denied', stored(), now)).toMatchObject({ error: 'cancelled' });
});

test('jamais de redirection vers un autre site', () => {
  for (const p of ['https://mal.test', '//mal.test', '/\\mal.test', '\\\\mal.test', 'javascript:alert(1)', '/a\tb', '', null, 3]) expect(internalPath(p)).toBe('/blade');
  expect(internalPath('/blade/client/reserver?pro=1')).toBe('/blade/client/reserver?pro=1');
});

test('deux onglets : chaque retour ne prend que sa demande, une seule fois', () => {
  const map = new Map([['blade-google-login:s1', 'un'], ['blade-google-login:s2', 'deux']]);
  const storage = { getItem: (k: string) => map.get(k) ?? null, removeItem: (k: string) => void map.delete(k) } as unknown as Storage;
  expect(takePending('#state=s1&id_token=x', storage)).toBe('un');
  expect(takePending('#state=s1&id_token=x', storage)).toBe(null);
  expect(takePending('#id_token=x', storage)).toBe(null);
  expect(takePending('#state=s2&id_token=x', storage)).toBe('deux');
});
