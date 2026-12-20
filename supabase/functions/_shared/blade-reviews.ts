// Demande d'avis client après un rendez-vous BLADE : un seul email par réservation
// (blade_reviews.booking_id unique, envoi seulement quand la ligne vient d'être créée),
// lien à jeton vers /blade/avis, valable 60 jours. Les clients désinscrits des relances du pro ne sont pas sollicités.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { BLADE_SITE, esc, frDate, layout, sendEmail } from './blade-email.ts';
import { parisInstant } from './blade-booking-rules.ts';

export type ReviewBooking = { blade_duration_minutes?: number | null; id: string; provider_id: string; client_id?: string | null; client_name: string; client_email: string; appointment_date: string; appointment_time?: string | null; services?: { name?: string; duration_minutes?: number | null } | null };

/** Vrai quand le rendez-vous est terminé (heure de Paris + durée de la prestation). */
export function appointmentEnded(b: ReviewBooking, now = new Date()): boolean {
  if (!b.appointment_time) return false;
  const end = parisInstant(b.appointment_date, String(b.appointment_time)).getTime() + (Number(b.blade_duration_minutes ?? b.services?.duration_minutes) || 0) * 60000;
  return Number.isFinite(end) && end <= now.getTime();
}

/** Crée la demande d'avis de la réservation et envoie l'email, une seule fois. */
export async function requestReview(db: SupabaseClient, b: ReviewBooking, proName: string, replyTo?: string | null): Promise<'sent' | 'already' | 'optout' | 'failed'> {
  if (!b.client_email) return 'failed';
  if (b.client_id) {
    const { data: out, error: outError } = await db.from('blade_relance_optouts').select('client_id').eq('provider_id', b.provider_id).eq('client_id', b.client_id).limit(1);
    if (outError) return 'failed';
    if (out?.length) return 'optout';
  }
  const { data: created, error } = await db.from('blade_reviews')
    .upsert({ provider_id: b.provider_id, booking_id: b.id, client_name: b.client_name || 'Client', client_email: b.client_email }, { onConflict: 'booking_id', ignoreDuplicates: true })
    .select('token');
  if (error) return 'failed';
  const row = created?.[0];
  if (!row) return 'already';
  const link = (note?: number) => `${BLADE_SITE}/avis?t=${row.token}${note ? `&note=${note}` : ''}`;
  const service = b.services?.name ?? 'ta prestation';
  const stars = `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:18px 0"><tr>${[1, 2, 3, 4, 5].map(n =>
    `<td style="padding:0 6px 0 0"><a href="${esc(link(n))}" style="display:inline-block;width:44px;height:44px;line-height:44px;text-align:center;border-radius:22px;background:#f3ede4;color:#4a3529;text-decoration:none;font-size:22px" aria-label="${n} sur 5">&#9733;</a></td>`).join('')}</tr></table>`;
  const ok = await sendEmail([b.client_email], `BLADE — Ton avis sur ${proName}`,
    layout('Comment s’est passé ton rendez-vous ?', `<p>Bonjour ${esc(b.client_name)},</p><p>Tu avais rendez-vous avec <strong>${esc(proName)}</strong> le ${esc(frDate(b.appointment_date))} pour ${esc(service)}. Ton avis aide ${esc(proName)} et les autres clients.</p><p style="margin-bottom:0">Touche une étoile pour noter :</p>${stars}<p>Tu peux aussi ajouter un commentaire. Ça prend 30 secondes. Tu ne recevras pas d’autre demande pour ce rendez-vous.</p>`,
      { label: 'Donner mon avis', url: link() }), `blade-review-${b.id}`, replyTo ?? undefined);
  return ok ? 'sent' : 'failed';
}
