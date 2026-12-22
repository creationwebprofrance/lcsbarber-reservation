// BLADE provider page customization and loyalty cards: reads and owner-validated RPC writes.
import { readUrls, saveUrl, SIGNED_SECONDS } from './signed-url-cache';
import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import type { Review, Service } from './data';
import { DEFAULT_ACCENT, ALL_SECTIONS, type FontKey, type Reward, type SectionKey, type Widget, type LogoStyle, type LayoutKey } from './customization-model';
import { allowedModes, type BookingModes, type Question, type StepOrder } from '../../supabase/functions/_shared/blade-booking-rules';

const db = supabase as SupabaseClient;
async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}
type State<T> = { data: T | null; loading: boolean; error: string | null };
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): State<T> {
  const [state, setState] = useState<State<T>>({ data: null, loading: true, error: null });
  useEffect(() => {
    let alive = true; setState(s => ({ ...s, loading: true }));
    load().then(data => alive && setState({ data, loading: false, error: null })).catch(e => alive && setState({ data: null, loading: false, error: e?.message || 'Erreur de chargement' }));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

export type PageSettings = {
  accent_color: string; font_key: FontKey; logo_path: string | null; cover_path: string | null; bio: string | null; city: string | null; salon_address: string | null; salon_address_visible: boolean;
  instagram: string | null; tiktok: string | null; sections: SectionKey[]; gallery_paths: string[]; gallery_media: import('./media-settings').GalleryMedia; booking_modes: BookingModes; step_order: StepOrder;
  welcome_message: string | null; booking_rules: string | null; custom_questions: Question[];
  widgets: Widget[] | null; logo_style: LogoStyle | null; layout: LayoutKey;
};
export const DEFAULT_PAGE: PageSettings = {
  accent_color: DEFAULT_ACCENT, font_key: 'classique', logo_path: null, cover_path: null, bio: null, city: null, salon_address: null, salon_address_visible: true, instagram: null, tiktok: null,
  sections: ALL_SECTIONS, gallery_paths: [], gallery_media: {}, booking_modes: 'both', step_order: 'service', welcome_message: null, booking_rules: null, custom_questions: [], widgets: null, logo_style: null, layout: 'classique',
};
export type OpeningHour = { day_of_week: number; start_time: string; end_time: string; mode: string };
export type PublicPage = { complete?: boolean; bookable?: boolean; provider_id: string; name: string; is_lcs: boolean; is_premium?: boolean; layout_locked?: boolean; page: Partial<PageSettings> | null; trades?: string[]; services: Service[]; categories?: import('./service-categories-model').ServiceCategory[]; reviews: Review[]; hours: OpeningHour[] };
export const pageOf = (p: PublicPage): PageSettings => ({ ...DEFAULT_PAGE, ...(p.page ?? {}) } as PageSettings);

/** Public profile + booking settings of an active provider (null id = LCS Barber). */
/** Avis BLADE envoyés depuis l'email de demande d'avis (prénom seulement), ajoutés aux avis historiques. */
type BladeReviewRow = { first_name: string; rating: number; comment: string | null; submitted_at: string };
async function withBladeReviews(page: PublicPage | null): Promise<PublicPage | null> {
  if (!page?.provider_id) return page;
  const { data, error } = await supabase.rpc('blade_public_reviews' as never, { p_provider: page.provider_id } as never);
  const rows = !error && Array.isArray((data as { reviews?: unknown } | null)?.reviews) ? (data as { reviews: BladeReviewRow[] }).reviews : [];
  if (!rows.length) return page;
  const extra = rows.map((r, i) => ({ id: `blade-${i}-${r.submitted_at}`, client_name: r.first_name, rating: r.rating, comment: r.comment, created_at: r.submitted_at }));
  return { ...page, reviews: [...extra, ...(page.reviews ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)) };
}
export const usePublicPage = (providerId: string | null, refresh = 0) => useAsync(async () => {
  const page = await rpc<PublicPage | null>('blade_public_page', { p_provider: providerId });
  // Le propriétaire reçoit aussi ses prestations sans tarif pour l’éditeur, jamais pour réserver.
  if (page?.complete === false) page.services = page.services.filter(s => s.price > 0);
  return withBladeReviews(page);
}, [providerId, refresh]);
/** Nom court (ou identifiant) d’un profil public → prestataire et nom court actuel. */
export const profileLink = (ref: string) => rpc<{ provider_id: string; slug: string } | null>('blade_profile_link', { p_ref: ref });
// Seuls les formulaires du propriétaire doivent recharger une adresse masquée.
export const useEditablePage = (providerId: string | null, refresh = 0) => useAsync(async () => {
  if (!providerId) return null;
  const data = await withBladeReviews(await rpc<PublicPage | null>('blade_public_page', { p_provider: providerId }));
  if (data?.page?.salon_address_visible !== false) return data;
  const salon_address = await rpc<string | null>('blade_my_salon_address', { p_provider: providerId });
  return { ...data, page: { ...data.page, salon_address } };
}, [providerId, refresh]);

export const savePage = (values: Partial<PageSettings>) => rpc<PageSettings>('blade_save_page', { p_values: values });

/** Le menu n'a besoin ni des avis supplémentaires ni de l'adresse privée. */
export function useMyModes(providerId: string | null) {
  const [saved, setSaved] = useState<{ id: string; mode: BookingModes } | null>(null);
  const { data } = useAsync(async () => {
    if (!providerId) return null;
    const page = await rpc<PublicPage | null>('blade_public_page', { p_provider: providerId });
    return page && { id: page.provider_id, mode: page.page?.booking_modes, isLcs: page.is_lcs };
  }, [providerId]);
  const current = data?.id === providerId ? data : null;
  const mode = saved?.id === providerId ? saved.mode : current?.mode;
  async function saveMyPage(values: Partial<PageSettings>) {
    const page = await savePage(values);
    if (providerId) setSaved({ id: providerId, mode: page.booking_modes });
    return page;
  }
  return { modes: allowedModes(mode), isLcs: !!current?.isLcs, saveMyPage };
}

import { compressImage } from '@/lib/compress-image';

export const MEDIA_BUCKET = 'blade-provider-media';
const MEDIA_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const VIDEO_TYPES: Record<string, string> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
export async function uploadMedia(providerId: string, file: File, kind: 'logo' | 'cover' | 'gallery'): Promise<string> {
  // Photos compressées dans le navigateur (au plus 2000 px, WebP) pour économiser le stockage.
  if (MEDIA_TYPES[file.type]) {
    if (file.size > 25 * 1024 * 1024) throw new Error('Photo trop lourde (25 Mo maximum).');
    file = await compressImage(file, kind);
  }
  const video = kind === 'gallery' ? VIDEO_TYPES[file.type] : undefined;
  const ext = MEDIA_TYPES[file.type] ?? video;
  if (!ext) throw new Error(kind === 'gallery' ? 'Format non accepté : JPEG, PNG, WebP, MP4, WebM ou MOV.' : 'Format non accepté : JPEG, PNG ou WebP.');
  if (video ? file.size > 20 * 1024 * 1024 : file.size > 5 * 1024 * 1024) throw new Error(video ? 'Vidéo trop lourde (20 Mo maximum). Exporte-la en 720p depuis ton téléphone.' : 'Photo trop lourde (5 Mo maximum).');
  const path = `${providerId}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false });
  if (error) throw new Error(video ? 'Envoi de la vidéo impossible. Réessaie.' : 'Envoi de la photo impossible. Réessaie.');
  return path;
}
// Plusieurs composants peuvent demander le même logo pendant la signature.
const pending = new Map<string, Promise<void>>();
async function signMedia(paths: string[], now: number) {
  try {
    const { data } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrls(paths, SIGNED_SECONDS);
    for (const row of data ?? []) {
      if (row.path && row.signedUrl) saveUrl(row.path, row.signedUrl, now);
    }
  } catch { /* Les médias déjà en cache restent disponibles. */ }
  finally { for (const path of paths) pending.delete(path); }
}

/** Temporary links for provider photos (the bucket is private; published photos are readable by everyone). */
export function useMediaUrls(paths: (string | null | undefined)[]) {
  const list = [...new Set(paths.filter((p): p is string => !!p))];
  const key = list.join('|');
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!list.length) { setUrls({}); return; }
    let alive = true;
    const now = Date.now();
    const { urls: cached, refresh } = readUrls(list, now);
    setUrls(cached);
    if (!refresh.length) return;
    const missing = refresh.filter(path => !pending.has(path));
    if (missing.length) {
      const request = signMedia(missing, now);
      for (const path of missing) pending.set(path, request);
    }
    Promise.all(refresh.map(path => pending.get(path))).then(() => {
      if (alive) setUrls(readUrls(list, Date.now()).urls);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return urls;
}

// ---- Loyalty ----
export type LoyaltyProgram = { active: boolean; name: string; kind: 'visits' | 'euros'; points_per_visit: number; points_per_euro: number; rewards: Reward[]; design?: string };
export type LoyaltyEvent = { kind: string; delta: number; label: string | null; created_at: string };
export type LoyaltyCard = { id: string; code: string; points: number; client_name: string; client_email: string | null; sent_at: string | null; provider_id: string; provider_name: string;
  accent_color: string; font_key: FontKey; logo_path: string | null; program: LoyaltyProgram; events: LoyaltyEvent[] };
export type CardRow = { id: string; code: string; client_name: string; client_email: string; points: number; sent_at: string | null; created_at: string; updated_at: string };

export const loyaltyOverview = () => rpc<{ program: LoyaltyProgram | null; cards: CardRow[] }>('blade_loyalty_overview');
export const saveProgram = (v: LoyaltyProgram) => rpc<LoyaltyProgram>('blade_loyalty_save_program', { p_values: v });
export const issueCard = (email: string, name: string) => rpc<LoyaltyCard>('blade_loyalty_issue_card', { p_email: email, p_name: name });
export const findCard = (code: string) => rpc<LoyaltyCard>('blade_loyalty_find', { p_code: code });
export const addPoints = (card: string, kind: 'visit' | 'amount' | 'manual', o: { amount?: number; points?: number; label?: string } = {}) =>
  rpc<LoyaltyCard>('blade_loyalty_add', { p_card: card, p_kind: kind, p_amount: o.amount ?? null, p_points: o.points ?? null, p_label: o.label ?? null });
export const redeemReward = (card: string, reward: string) => rpc<LoyaltyCard>('blade_loyalty_redeem', { p_card: card, p_reward: reward });
export const publicCard = (code: string) => rpc<LoyaltyCard | null>('blade_loyalty_public_card', { p_code: code });
export const myCards = () => rpc<LoyaltyCard[]>('blade_my_loyalty_cards');
export async function sendCardEmail(cardId: string): Promise<'sent' | 'disabled' | 'failed'> {
  const { data, error } = await supabase.functions.invoke('blade-notify', { body: { event: 'loyalty_card', card_id: cardId } });
  if (error) return 'failed';
  return data?.email_sent ? 'sent' : data?.reason === 'emails_disabled' ? 'disabled' : 'failed';
}
/** Lien signé « Ajouter à Google Wallet » ; null si Google Wallet n'est pas configuré ou si la carte n'est pas disponible. */
export async function googleWalletLink(code: string): Promise<string | null> {
  const { data, error } = await supabase.functions.invoke('blade-wallet', { body: { action: 'google_save', code } });
  return !error && typeof data?.url === 'string' && data.url.startsWith('https://pay.google.com/') ? data.url : null;
}
/** Met à jour le solde dans le Google Wallet du client, s'il y a ajouté sa carte. Sans effet sinon ; n'échoue jamais. */
export function syncWallet(code: string) {
  void supabase.functions.invoke('blade-wallet', { body: { action: 'google_sync', code } }).catch(() => undefined);
}
/** Après un changement de programme : met à jour toutes les cartes du pro dans Google Wallet (pause, nom). N'échoue jamais. */
export function syncWalletProgram() {
  void supabase.functions.invoke('blade-wallet', { body: { action: 'google_provider' } }).catch(() => undefined);
}
export const cardLink = (code: string) => `${window.location.origin}/blade/fidelite/${code}`;
export const scanLink = (code: string) => `${window.location.origin}/blade/pro/fidelite?carte=${code}`;
