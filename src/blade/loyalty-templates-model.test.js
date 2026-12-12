import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { CARD_DESIGNS, DESIGNS, PROGRAM_TEMPLATES, designOf, templateRewards } from './loyalty-templates-model';

describe('modèles de carte de fidélité', () => {
  test('designOf retombe sur Signature pour une valeur inconnue', () => {
    expect(designOf('cuir')).toBe('cuir');
    expect(designOf(undefined)).toBe('signature');
    expect(designOf('rose')).toBe('signature');
  });
  test('chaque design a sa fiche et ses textures existent', () => {
    for (const k of CARD_DESIGNS) {
      expect(DESIGNS[k].key).toBe(k);
      if (DESIGNS[k].texture) expect(existsSync(`public${DESIGNS[k].texture}`)).toBe(true);
    }
  });
  test('les programmes types respectent les règles du serveur', () => {
    for (const t of PROGRAM_TEMPLATES) {
      expect(CARD_DESIGNS).toContain(t.design);
      expect(t.name.length).toBeGreaterThanOrEqual(2);
      expect(t.rewards.length).toBeGreaterThan(0);
      expect(t.rewards.length).toBeLessThanOrEqual(8);
      const rs = templateRewards(t);
      expect(new Set(rs.map(r => r.id)).size).toBe(rs.length);
      for (const r of rs) { expect(r.id).toMatch(/^[a-z0-9-]{1,40}$/); expect(r.label.length).toBeGreaterThanOrEqual(2); expect(Number.isInteger(r.points) && r.points >= 1).toBe(true); }
    }
  });
});
