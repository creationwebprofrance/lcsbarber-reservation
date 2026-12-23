import { expect, test } from 'bun:test';
import { agendaOpen, profileUrl } from './pro-home-model';
import { newFeatureSteps } from '../../supabase/functions/_shared/blade-profile-reminder';

test('agenda ouvert : une plage ou une date ouverte suffit', () => {
  expect(agendaOpen({ rules: [], overrides: [] })).toBe(false);
  expect(agendaOpen(null)).toBe(false);
  expect(agendaOpen({ rules: [{}], overrides: [] })).toBe(true);
  expect(agendaOpen({ rules: [], overrides: [{ is_available: false }] })).toBe(false);
  expect(agendaOpen({ rules: [], overrides: [{ is_available: true }] })).toBe(true);
});
test('lien du profil', () => expect(profileUrl('https://x.test', 'jj-hairstyles')).toBe('https://x.test/blade/profil/jj-hairstyles'));
test('nouveautés de l’e-mail de relance', () => {
  expect(newFeatureSteps({ agenda: true, level: true }).map(s => s.path)).toEqual(['/pro/agenda', '/pro/profil']);
  expect(newFeatureSteps({ agenda: false, level: true }).length).toBe(1);
  expect(newFeatureSteps({ agenda: false, level: false })).toEqual([]);
});
