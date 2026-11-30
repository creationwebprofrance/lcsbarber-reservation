import { describe, expect, test } from 'bun:test';
import { stepsFor, allowedModes, checkAnswers, quote, DEFAULT_PRICING as P } from '../../supabase/functions/_shared/blade-booking-rules.ts';
import { brandVars, readableOn, nextReward, pointsForAmount, codeFromScan, moveItem, toggleSection, parseOptions, layoutOf, layoutAllowed, LAYOUT_KEYS, availableRewards, lastUndoable, matchClients, isCardPath, fill, UNDO_WINDOW_MS } from './customization-model.ts';

describe('Provider booking page settings', () => {
  test('step order follows the provider choice, e.g. date before the prestation', () => {
    expect(stepsFor('service', 'both')).toEqual(['service', 'place', 'date', 'time', 'recap']);
    expect(stepsFor('place', 'both')).toEqual(['place', 'service', 'date', 'time', 'recap']);
    expect(stepsFor('date', 'both')).toEqual(['place', 'date', 'time', 'service', 'recap']);
  });
  test('a provider offering only one place skips the place step', () => {
    expect(allowedModes('domicile')).toEqual(['domicile']);
    expect(allowedModes('both')).toEqual(['domicile', 'deplacement']);
    expect(stepsFor('date', 'deplacement')).toEqual(['date', 'time', 'service', 'recap']);
  });
  const questions = [
    { id: 'q-hair', label: 'Type de cheveux', type: 'choice', required: true, options: ['Lisses', 'Bouclés'] },
    { id: 'q-allergy', label: 'Allergies ?', type: 'yesno', required: false },
  ];
  test('a required question must be answered and choices must match', () => {
    expect(checkAnswers(questions, {}).error).toContain('Type de cheveux');
    expect(checkAnswers(questions, { 'q-hair': 'Crépus' }).error).toContain('invalide');
    expect(checkAnswers(questions, { 'q-hair': 'Bouclés', 'q-allergy': 'Peut-être' }).error).toContain('invalide');
    expect(checkAnswers(questions, { 'q-hair': ' Bouclés ', 'q-allergy': 'Non' }).rows).toEqual([
      { id: 'q-hair', label: 'Type de cheveux', answer: 'Bouclés' }, { id: 'q-allergy', label: 'Allergies ?', answer: 'Non' }]);
  });
  test('other providers use their catalogue price when the client comes to them', () => {
    expect(quote({ name: 'Tresses', price: 45 }, 'domicile', '2026-11-12', '14:00', '2026-11-01', P, 0, null).total).toBe(45);
    expect(quote({ name: 'Tresses', price: 45 }, 'domicile', '2026-11-12', '14:00', '2026-11-01', P)).toBeNull();
  });
});

describe('Provider profile look', () => {
  test('the accent color becomes the primary color, with readable text', () => {
    expect(brandVars('#0A0A0A', 'classique')['--primary']).toBe('0 0% 4%');
    expect(brandVars('#0A0A0A', 'classique')['--primary-foreground']).toBe('0 0% 100%');
    expect(readableOn('#F5D90A')).toBe('dark');
    expect(brandVars('#F5D90A', 'urbaine')['--blade-brand-heading']).toContain('Bebas Neue');
  });
  test('sections can be hidden and reordered', () => {
    expect(moveItem(['services', 'gallery', 'reviews'], 2, -1)).toEqual(['services', 'reviews', 'gallery']);
    expect(toggleSection(['services', 'gallery'], 'gallery')).toEqual(['services']);
    expect(parseOptions('Court, Long, Court, ')).toEqual(['Court', 'Long']);
  });
});

describe('Loyalty card', () => {
  const rewards = [{ id: 'r-b', label: 'Coupe offerte', points: 10 }, { id: 'r-a', label: 'Soin', points: 5 }];
  test('next reward is the cheapest one not reached yet', () => {
    expect(nextReward(3, rewards)).toEqual({ reward: rewards[1], missing: 2, pct: 60 });
    expect(nextReward(7, rewards)?.reward.label).toBe('Coupe offerte');
    expect(nextReward(10, rewards)).toBeNull();
  });
  test('points per euro are rounded down like the server', () => {
    expect(pointsForAmount(19.99, 1)).toBe(19);
    expect(pointsForAmount(25, 0.5)).toBe(12);
    expect(pointsForAmount(0, 1)).toBe(0);
  });
  test('a scanned QR link or pasted code opens the card', () => {
    const code = 'a'.repeat(32) + 'b'.repeat(32);
    expect(codeFromScan(`https://x.app/blade/pro/fidelite?carte=${code}`)).toBe(code);
    expect(codeFromScan(code.toUpperCase())).toBe(code);
    expect(codeFromScan('bonjour')).toBeNull();
  });
});

import { widgetsOf, addWidget, canAddWidget, moveWidget, sectionsOfWidgets } from './customization-model.ts';
describe('Profile widgets', () => {
  test('older pages get bio and social first, then their sections', () => {
    expect(widgetsOf({ sections: ['services', 'reviews'] }).map(w => w.type)).toEqual(['about', 'social', 'services', 'reviews']);
    expect(widgetsOf({ widgets: [], sections: ['services'] })).toEqual([]);
  });
  test('each block once, except free text', () => {
    const a = addWidget([], 'services', 's');
    expect(addWidget(a, 'services')).toBe(a);
    expect(canAddWidget(a, 'text')).toBe(true);
    expect(addWidget(addWidget(a, 'text', 't1'), 'text', 't2').map(w => w.id)).toEqual(['s', 't1', 't2']);
  });
  test('drag and drop moves a block and keeps legacy sections in sync', () => {
    const list = ['about', 'services', 'gallery', 'text'].map(type => ({ id: type, type, size: 'full' }));
    const moved = moveWidget(list, 2, 0);
    expect(moved.map(w => w.type)).toEqual(['gallery', 'about', 'services', 'text']);
    expect(moveWidget(list, 0, 9)).toBe(list);
    expect(sectionsOfWidgets(moved)).toEqual(['gallery', 'services']);
  });
});

import { cleanLogoStyle, logoStyleVars, logoPinHtml, isVideoPath } from './customization-model.ts';
describe('Logo adjustments', () => {
  test('values stay within the same bounds as the server', () => {
    expect(cleanLogoStyle({ zoom: 9, x: -4, y: 30, fit: 'contain', bg: '#ffffff' })).toEqual({ zoom: 3, x: 0, y: 30, fit: 'contain', bg: '#ffffff' });
    expect(cleanLogoStyle(null)).toEqual({ zoom: 1, x: 50, y: 50, fit: 'cover', bg: null });
    expect(cleanLogoStyle({ bg: 'red' }).bg).toBe(null);
  });
  test('centre offset and size become CSS variables, also on the map pin', () => {
    expect(logoStyleVars({ zoom: 1.5, x: 60, y: 40 })).toEqual({ '--logo-zoom': '1.5', '--logo-tx': '10%', '--logo-ty': '-10%', '--logo-fit': 'cover' });
    expect(logoPinHtml('https://x/y.png', 'Lou', { zoom: 2 })).toContain('--logo-zoom:2');
    expect(logoPinHtml(undefined, '<b>', null)).toContain('&#60;');
  });
  test('gallery videos are recognised by extension', () => {
    expect(isVideoPath('a/gallery-1.MP4')).toBe(true);
    expect(isVideoPath('a/gallery-1.webp')).toBe(false);
  });
});

describe('Profile page layouts', () => {
  test('unknown or missing layouts fall back to the classic page', () => {
    expect(layoutOf(undefined)).toBe('classique');
    expect(layoutOf('xyz')).toBe('classique');
    expect(layoutOf(null)).toBe('classique');
    expect(layoutOf('constructor')).toBe('classique');
    expect(layoutOf('__proto__')).toBe('classique');
  });
  test('the four layouts match the values accepted by the database', () => {
    expect(LAYOUT_KEYS).toEqual(['classique', 'agenda', 'vitrine', 'salon']);
    for (const k of LAYOUT_KEYS) expect(layoutOf(k)).toBe(k);
  });
});

test('modèles Vitrine et Salon réservés au plan Premium', () => {
  expect(layoutAllowed('classique', 'free')).toBe(true);
  expect(layoutAllowed('agenda', 'pro')).toBe(true);
  expect(layoutAllowed('vitrine', 'pro')).toBe(false);
  expect(layoutAllowed('salon', 'free')).toBe(false);
  expect(layoutAllowed('salon', undefined)).toBe(false);
  expect(layoutAllowed('vitrine', 'premium')).toBe(true);
});

describe('Ergonomie de la carte de fidélité', () => {
  const rewards = [{ id: 'a', label: 'Shampoing', points: 5 }, { id: 'b', label: 'Coupe offerte', points: 10 }, { id: 'c', label: 'Soin', points: 20 }];
  test('les récompenses disponibles sont celles que le solde couvre, la plus chère en premier', () => {
    expect(availableRewards(4, rewards)).toEqual([]);
    expect(availableRewards(12, rewards).map(r => r.id)).toEqual(['b', 'a']);
    expect(availableRewards(20, rewards).map(r => r.id)).toEqual(['c', 'b', 'a']);
  });
  test('seule la dernière opération récente peut être annulée, et une seule fois', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const at = (min) => new Date(now - min * 60_000).toISOString();
    expect(lastUndoable([{ kind: 'visit', delta: 1, label: 'Visite', created_at: at(2) }], now)).toEqual({ label: 'Visite', delta: 1 });
    expect(lastUndoable([{ kind: 'reward', delta: -10, label: 'Récompense : Coupe', created_at: at(1) }], now)).toEqual({ label: 'Récompense : Coupe', delta: -10 });
    expect(lastUndoable([{ kind: 'visit', delta: 1, label: 'Visite', created_at: at(UNDO_WINDOW_MS / 60_000 + 1) }], now)).toBeNull();
    expect(lastUndoable([{ kind: 'manual', delta: -1, label: 'Annulation : Visite', created_at: at(1) }], now)).toBeNull();
    expect(lastUndoable([], now)).toBeNull();
  });
  test('la recherche de client ignore accents et casse, et exige tous les mots', () => {
    const clients = [{ name: 'Éloïse Martin', email: 'eloise@example.com' }, { name: 'Marc Durand', email: 'marc@example.com' }];
    expect(matchClients('eloise', clients).map(c => c.name)).toEqual(['Éloïse Martin']);
    expect(matchClients('MAR', clients).length).toBe(2);
    expect(matchClients('marc dur', clients).map(c => c.name)).toEqual(['Marc Durand']);
    expect(matchClients('  ', clients)).toEqual([]);
  });
  test('la page carte est reconnue pour garder l’icône d’écran d’accueil sur la carte', () => {
    expect(isCardPath('/blade/fidelite/abc')).toBe(true);
    expect(isCardPath('/blade/client/fidelite')).toBe(false);
    expect(isCardPath('/blade/pro/fidelite')).toBe(false);
    expect(fill('Encore {n} pour « {r} »', { n: '3 points', r: 'Coupe' })).toBe('Encore 3 points pour « Coupe »');
  });
});

test('la page carte a son propre titre d’onglet, pas celui de l’accueil', async () => {
  const { metaFor } = await import('./seo.ts');
  expect(metaFor('/blade/fidelite/' + '0'.repeat(64)).title).toBe('Ma carte de fidélité — BLADE Hairstyle');
  expect(metaFor('/blade').title).not.toContain('carte de fidélité');
});
