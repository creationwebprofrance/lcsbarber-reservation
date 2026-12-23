// BLADE automatic emails triggered by a signed-in user action. Every event re-checks
// ownership and the provider's "emails automatiques" option server-side.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { mediaEmail } from '../_shared/blade-media-email.ts';
import { bookingAtHome } from '../_shared/blade-booking-rules.ts';
import { announcementEmail } from '../_shared/blade-announcement.ts';
import { sendReservedMedia, BLADE_SITE, detailRows, esc, frDate, layout, loyaltyCardHtml, sendEmail, superadminEmails } from '../_shared/blade-email.ts';
import { appointmentEnded, requestReview, type ReviewBooking } from '../_shared/blade-reviews.ts';
import { allowRequest } from '../_shared/rate-limit.ts';
import { LCS_PROVIDER_USER } from '../_shared/slot-requests.ts';
import { missingProfileSteps, newFeatureSteps, type ProfileStep } from '../_shared/blade-profile-reminder.ts';

const Body = z.discriminatedUnion('event', [
  z.object({ event: z.literal('announcement'), announcement_id: z.uuid(), provider_id: z.uuid() }).strict(),
  z.object({ event: z.literal('slot_request_refused'), request_id: z.uuid() }),
  z.object({ event: z.literal('slot_request_info'), request_id: z.uuid() }),
  z.object({ event: z.literal('slot_request_completed'), request_id: z.uuid() }),
  z.object({ event: z.literal('provider_registered') }),
  z.object({ event: z.literal('provider_status'), provider_id: z.uuid() }),
  z.object({ event: z.literal('profile_incomplete_reminder'), provider_id: z.uuid() }).strict(),
  z.object({ event: z.literal('booking_confirmed'), booking_id: z.uuid() }),
  z.object({ event: z.literal('booking_updated'), change_id: z.uuid() }).strict(),
  z.object({ event: z.literal('booking_cancelled'), booking_id: z.uuid() }),
  z.object({ event: z.literal('offer_reply'), reply_id: z.uuid() }),
  z.object({ event: z.literal('loyalty_card'), card_id: z.uuid() }),
  z.object({ event: z.literal('media_comment'), comment_id: z.uuid() }).strict(),
  z.object({ event: z.literal('review_request'), booking_id: z.uuid() }),
]);
const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

type Provider = { id: string; user_id: string; status: string; display_name: string | null; email: string | null; opt_auto_emails: boolean };

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return res({ error: 'Method not allowed' }, 405);
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return res({ error: 'Service indisponible' }, 503);
  const db = createClient(url, key, { auth: { persistSession: false } });
  const token = req.headers.get('Authorization')?.replace(/^Bearer /, '');
  if (!token) return res({ error: 'Unauthorized' }, 401);
  const { data: { user }, error: authError } = await db.auth.getUser(token);
  if (authError || !user) return res({ error: 'Unauthorized' }, 401);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return res({ error: 'Requête invalide' }, 400);
  const input = parsed.data;

  const providerOf = async (filter: { id?: string; user_id?: string }) => {
    let q = db.from('blade_providers').select('id,user_id,status,display_name,email,opt_auto_emails');
    if (filter.id) q = q.eq('id', filter.id); if (filter.user_id) q = q.eq('user_id', filter.user_id);
    const { data } = await q.maybeSingle(); return data as Provider | null;
  };
  const isSuperadmin = async () => { const { data } = await db.from('user_roles').select('id').eq('user_id', user.id).eq('role', 'superadmin'); return !!data?.length; };

  try {
    if (input.event === 'media_comment') {
      if (!(await allowRequest(req, 'media-comment', 60, 3600))) return res({ error: 'Trop de demandes, réessaie plus tard.' }, 429);
      if (!Deno.env.get('RESEND_API_KEY')) return res({ error: 'Service indisponible' }, 503);
      const { data, error } = await db.rpc('blade_claim_media_comment', {
        p_comment: input.comment_id, p_actor: user.id,
      });
      if (error) return res({ error: 'Service indisponible' }, 503);
      const sent = data && await sendReservedMedia(data.email, mediaEmail(BLADE_SITE, data), 'blade-comment-' + input.comment_id);
      console.info({ comments: Number(!!sent) });
      // Ne pas révéler la préférence du destinataire à l'auteur.
      return res({ ok: true });
    }
    if (input.event === 'announcement') {
      if (!(await isSuperadmin())) return res({ error: 'Accès refusé' }, 403);
      const { announcement_id, provider_id } = input;
      const ids = { p_announcement: announcement_id, p_provider: provider_id };
      const { data: reservation, error } = await db.rpc('blade_reserve_announcement_email', { ...ids, p_sender: user.id });
      if (error || !reservation) return res({ error: 'Annonce indisponible' }, 503);
      if (reservation.reason) return res({ email_sent: false, reason: reservation.reason });
      const { subject, html } = announcementEmail(reservation, BLADE_SITE);
      const sent = await sendEmail([reservation.email], subject, html, `blade-news-${announcement_id}-${provider_id}-${reservation.attempt}`, undefined, undefined, true);
      const result = await db.rpc('blade_finish_announcement_email', { ...ids, p_sent: sent });
      if (result.error || result.data !== true) return res({ error: 'Enregistrement non confirmé' }, 503);
      return res({ email_sent: sent, reason: sent ? undefined : 'failed' });
    }
    if (input.event === 'profile_incomplete_reminder') {
      if (!(await isSuperadmin())) return res({ error: 'Accès refusé' }, 403);
      // Nouveautés : signalées seulement si la lecture a réussi et que rien n'est encore rempli.
      // Lues avant la réservation : un échec ici ne laisse jamais une relance en attente.
      const today = new Date().toISOString().slice(0, 10);
      const [week, dates, lvl] = await Promise.all([
        db.from('blade_provider_hours').select('id').eq('provider_id', input.provider_id).limit(1),
        db.from('blade_provider_date_overrides').select('id').eq('provider_id', input.provider_id).eq('is_available', true).gte('date', today).limit(1),
        db.from('blade_providers').select('level').eq('id', input.provider_id).maybeSingle(),
      ]);
      const news = newFeatureSteps({
        agenda: !week.error && !dates.error && !week.data?.length && !dates.data?.length,
        level: !lvl.error && !!lvl.data && !lvl.data.level,
      });
      const { data: reservation, error } = await db.rpc('blade_reserve_profile_reminder', {
        p_provider: input.provider_id, p_sender: user.id,
      });
      if (error || !reservation) return res({ error: 'Relance indisponible' }, 503);
      if (reservation.reason) return res({ email_sent: false, reason: reservation.reason });

      // Message sobre et personnel (pas de logo, de bouton ni de mise en page de newsletter) :
      // ce sont ces éléments qui font classer un e-mail dans « Promotions » chez Gmail.
      const steps = missingProfileSteps(reservation.missing);
      const name = ((await providerOf({ id: input.provider_id }))?.display_name ?? '').trim().slice(0, 60);
      const title = steps.length > 1 ? `Ton profil BLADE : ${steps.length} points à compléter` : 'Ton profil BLADE : un point à compléter';
      const list = (l: ProfileStep[]) => l.map((st, i) => `<p style="margin:0 0 12px">${i + 1}. <b>${esc(st.title)}</b><br>${esc(st.why)}<br>${esc(st.action)} : <a href="${BLADE_SITE}${st.path}">${BLADE_SITE.replace('https://', '')}${st.path}</a></p>`).join('');
      const items = list(steps);
      const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#222">
<p>Bonjour${name ? ' ' + esc(name) : ''},</p>
<p>Ton profil BLADE est en ligne, mais il n’est pas encore complet : les clients voient la mention « Profil incomplet » sur ta fiche. Voici ${steps.length > 1 ? `les ${steps.length} points` : 'le point'} qu’il te reste à faire :</p>
${items}
<p>Une fois ${steps.length > 1 ? 'ces points faits' : 'ce point fait'}, la mention disparaît toute seule.</p>
${news.length ? `<p>Nouveau sur BLADE, tu peux maintenant :</p>\n${list(news)}` : ''}
<p>À bientôt,<br>L’équipe BLADE</p>
<p style="font-size:12px;color:#777">Tu reçois ce message parce que tu as un compte professionnel BLADE. <a href="${BLADE_SITE}/pro/profil" style="color:#777">Ne plus recevoir ces rappels</a></p>
</body></html>`;
      // Une réponse incertaine laisse la réservation bloquée pour éviter un doublon.
      const sent = await sendEmail([reservation.email], title, html, `blade-profile-${reservation.id}`, undefined, undefined, true);
      const result = await db.rpc('blade_finish_profile_reminder', { p_id: reservation.id, p_sent: sent });
      if (result.error || result.data !== true) return res({ error: 'Enregistrement non confirmé' }, 503);
      return res({ email_sent: sent, reason: sent ? undefined : 'failed' });
    }

    if (input.event === 'provider_registered') {
      const p = await providerOf({ user_id: user.id });
      if (!p || p.status !== 'pending') return res({ email_sent: false, reason: 'not_pending' });
      const admins = await superadminEmails(db);
      const name = p.display_name ?? p.email ?? 'Nouveau prestataire';
      const a = await sendEmail(admins, `BLADE — Nouveau prestataire à valider : ${name}`,
        layout('Nouveau prestataire à valider', `<p><strong>${esc(name)}</strong> (${esc(p.email)}) vient de créer un compte prestataire.</p><p>Ouvre ton espace superadmin pour valider son compte et choisir ses options.</p>`, { label: 'Ouvrir le superadmin', url: `${BLADE_SITE}/pro/superadmin` }), `blade-reg-admin-${p.id}`);
      const b = await sendEmail([p.email ?? user.email ?? ''], 'BLADE — Inscription reçue',
        layout('Inscription reçue', `<p>Bonjour ${esc(name)},</p><p>Ton compte prestataire est en attente de validation par l’équipe BLADE. Tu recevras un email dès qu'il sera activé.</p>`), `blade-reg-provider-${p.id}`);
      return res({ email_sent: a || b });
    }

    if (input.event === 'provider_status') {
      if (!(await isSuperadmin())) return res({ error: 'Forbidden' }, 403);
      const p = await providerOf({ id: input.provider_id });
      if (!p?.email) return res({ email_sent: false, reason: 'no_email' });
      if (p.status === 'pending') return res({ email_sent: false, reason: 'pending' });
      const active = p.status === 'active';
      const sent = await sendEmail([p.email], active ? 'BLADE — Ton compte prestataire est actif' : 'BLADE — Ton compte prestataire est suspendu',
        layout(active ? 'Ton compte est actif' : 'Ton compte est suspendu', active
          ? `<p>Bonjour ${esc(p.display_name)},</p><p>L’équipe BLADE a validé ton compte. Tu peux gérer ton profil, tes prestations, tes prix et tes rendez-vous depuis ton espace professionnel.</p>`
          : `<p>Bonjour ${esc(p.display_name)},</p><p>Ton compte prestataire a été suspendu par l’équipe BLADE. Ton profil n'apparaît plus dans la recherche. Contacte l’équipe BLADE pour en savoir plus.</p>`,
          active ? { label: 'Ouvrir mon espace', url: `${BLADE_SITE}/pro` } : undefined));
      return res({ email_sent: sent });
    }

    if ('request_id' in input) {
      if (!(await allowRequest(req, 'slot-request-notify', 30, 3600))) return res({ error: 'Trop de demandes.' }, 429);
      const completed = input.event === 'slot_request_completed';
      const info = input.event === 'slot_request_info';
      if (!completed) {
        // Même condition que has_role(auth.uid(), 'admin') dans « Admin reads slot requests ».
        const { data: admin } = await db.from('user_roles').select('id').eq('user_id', user.id).eq('role', 'admin').maybeSingle();
        if (!admin) return res({ error: 'Accès refusé' }, 403);
      }
      const query = db.from('slot_requests')
        .select('id,client_name,client_email,requested_date,requested_time,status,pro_note,client_reply,decided_at,completed_at')
        .eq('id', input.request_id);
      if (completed) query.eq('user_id', user.id);
      const { data: slot } = await query.maybeSingle();
      if (!slot) return res({ error: 'Demande introuvable' }, 404);
      const expected = completed ? 'completed' : info ? 'info_requested' : 'refused';
      if (slot.status !== expected) return res({ email_sent: false, reason: 'wrong_status' });
      const p = await providerOf({ user_id: LCS_PROVIDER_USER });
      if (p?.status !== 'active' || !p.opt_auto_emails) return res({ email_sent: false, reason: 'emails_disabled' });

      const rows = detailRows([['Date souhaitée', frDate(slot.requested_date)], ['Heure', slot.requested_time.slice(0, 5)]]);
      const key = `blade-${input.event}-${slot.id}-${completed ? slot.completed_at : slot.decided_at}`;
      if (completed) {
        const sent = await sendEmail([p.email ?? ''], 'BLADE — Demande de créneau complétée',
          layout('Demande de créneau complétée', `<p>${esc(slot.client_name)} a répondu à ta question.</p>${rows}<p style="white-space:pre-wrap">${esc(slot.client_reply)}</p>`,
            { label: 'Ouvrir mon agenda', url: `${BLADE_SITE}/pro/agenda` }), key);
        return res({ email_sent: sent });
      }
      const title = info ? 'Informations nécessaires pour ta demande de créneau' : 'Demande de créneau refusée';
      const note = slot.pro_note ? `<p style="white-space:pre-wrap">${esc(slot.pro_note)}</p>` : '';
      const sent = await sendEmail([slot.client_email], `BLADE — ${title}`,
        layout(title, `<p>Bonjour ${esc(slot.client_name)},</p><p>${esc(p.display_name ?? 'LCS Barber')} ${info ? 'a besoin de précisions sur ta demande.' : 'ne peut pas accepter ta demande.'}</p>${rows}${note}`,
          info ? { label: 'Compléter ma demande', url: `${BLADE_SITE}/client/demande/${slot.id}` } : undefined), key, p.email ?? undefined);
      return res({ email_sent: sent });
    }

    if (input.event === 'booking_updated') {
      const { data: change, error } = await db.rpc('blade_claim_booking_change', { p_change: input.change_id, p_sender: user.id });
      if (error || !change) return res({ email_sent: false });
      const { data: b } = await db.from('bookings')
        .select('provider_id,client_name,client_email,client_address,appointment_date,appointment_time,total_price,blade_duration_minutes,services(name)')
        .eq('id', change.booking_id).eq('updated_at', change.booking_version)
        .in('status', ['pending', 'confirmed']).maybeSingle();
      if (!b?.provider_id) return res({ email_sent: false });
      const p = await providerOf({ id: b.provider_id });
      if (!p || p.user_id !== user.id || p.status !== 'active' || !p.opt_auto_emails) return res({ email_sent: false });
      const { data: page, error: pageError } = await db.from('blade_provider_pages').select('salon_address').eq('provider_id', p.id).maybeSingle();
      if (pageError) return res({ email_sent: false });
      const service = (b.services as { name?: string } | null)?.name ?? 'Prestation';
      const moved = change.old_date !== b.appointment_date || change.old_time !== b.appointment_time;
      const slot = (date: string, time: string) => `${frDate(date)} à ${time.slice(0, 5)}`;
      const rows: [string, string][] = [['Professionnel', p.display_name ?? 'BLADE']];
      if (moved) rows.push(['Ancien créneau', slot(change.old_date, change.old_time)]);
      rows.push([moved ? 'Nouveau créneau' : 'Créneau', slot(b.appointment_date, b.appointment_time)],
        ['Prestation', service], ['Durée', `${b.blade_duration_minutes} min`], ['Total', `${Number(b.total_price)} €`],
        ['Lieu', bookingAtHome(b.client_address, page?.salon_address) ? 'À domicile' : 'Sur place']);
      const title = 'Ton rendez-vous a été modifié';
      const sent = await sendEmail([b.client_email], title,
        layout(title, `<p>Bonjour ${esc(b.client_name)},</p>${detailRows(rows)}`,
          { label: 'Mes rendez-vous', url: `${BLADE_SITE}/client/rendez-vous` }),
        `blade-booking-change-${input.change_id}`, p.email ?? undefined);
      return res({ email_sent: sent });
    }

    if (input.event === 'booking_confirmed' || input.event === 'booking_cancelled') {
      const { data: b } = await db.from('bookings').select('id,provider_id,client_name,client_email,appointment_date,appointment_time,status,total_price,deposit_received_at,services(name)').eq('id', input.booking_id).maybeSingle();
      if (!b?.provider_id) return res({ error: 'Rendez-vous introuvable' }, 404);
      const p = await providerOf({ id: b.provider_id });
      if (!p) return res({ error: 'Rendez-vous introuvable' }, 404);
      const isOwner = p.user_id === user.id && p.status === 'active';
      const isClient = (user.email ?? '').toLowerCase() === String(b.client_email).toLowerCase();
      if (!isOwner && !(input.event === 'booking_cancelled' && isClient)) return res({ error: 'Forbidden' }, 403);
      if (input.event === 'booking_confirmed' && b.status !== 'confirmed') return res({ email_sent: false, reason: 'not_confirmed' });
      if (input.event === 'booking_cancelled' && b.status !== 'cancelled') return res({ email_sent: false, reason: 'not_cancelled' });
      if (!p.opt_auto_emails) return res({ email_sent: false, reason: 'emails_disabled' });
      const service = (b.services as { name?: string } | null)?.name ?? 'Prestation';
      const rows = detailRows([['Professionnel', p.display_name ?? 'BLADE'], ['Prestation', service], ['Date', frDate(b.appointment_date)], ['Heure', String(b.appointment_time).slice(0, 5)], ['Total', `${Number(b.total_price)} €`]]);
      const confirmed = input.event === 'booking_confirmed';
      const clientSent = await sendEmail([b.client_email], confirmed ? 'BLADE — Ton rendez-vous est confirmé' : 'BLADE — Ton rendez-vous est annulé',
        layout(confirmed ? 'Rendez-vous confirmé' : 'Rendez-vous annulé', `<p>Bonjour ${esc(b.client_name)},</p><p>${confirmed ? (b.deposit_received_at ? 'Ton acompte a bien été reçu. ' : '') + 'Ton rendez-vous est confirmé.' : 'Ton rendez-vous a été annulé.'}</p>${rows}`,
          { label: 'Mes rendez-vous', url: `${BLADE_SITE}/client/rendez-vous` }), `blade-${input.event}-client-${b.id}`, p.email ?? undefined);
      const providerSent = await sendEmail([p.email ?? ''], confirmed ? `BLADE — Rendez-vous confirmé : ${b.client_name}` : `BLADE — Rendez-vous annulé : ${b.client_name}`,
        layout(confirmed ? 'Rendez-vous confirmé' : 'Rendez-vous annulé', `<p>${confirmed ? 'Le rendez-vous suivant est confirmé.' : 'Le rendez-vous suivant a été annulé.'}</p>${detailRows([['Client', b.client_name], ['Email', b.client_email], ['Prestation', service], ['Date', frDate(b.appointment_date)], ['Heure', String(b.appointment_time).slice(0, 5)]])}`,
          { label: 'Ouvrir mon espace', url: `${BLADE_SITE}/pro` }), `blade-${input.event}-provider-${b.id}`);
      return res({ email_sent: clientSent || providerSent, client: clientSent, provider: providerSent });
    }

    if (input.event === 'review_request') {
      // Explicit provider action: ask the client of a past booking for a review (one request per booking).
      if (!(await allowRequest(req, 'review-request', 20, 3600))) return res({ error: 'Trop de demandes, réessaie plus tard.' }, 429);
      const { data: b } = await db.from('bookings').select('id,provider_id,client_id,client_name,client_email,appointment_date,appointment_time,status,blade_duration_minutes,services(name,duration_minutes)').eq('id', input.booking_id).maybeSingle();
      const p = b?.provider_id ? await providerOf({ id: b.provider_id }) : null;
      if (!b || !p || p.user_id !== user.id || p.status !== 'active') return res({ error: 'Forbidden' }, 403);
      if (!p.opt_auto_emails) return res({ email_sent: false, reason: 'emails_disabled' });
      // Rendez-vous terminé (heure + durée) et de moins de 30 jours.
      const rb = b as unknown as ReviewBooking;
      const recent = Date.parse(`${b.appointment_date}T12:00:00Z`) >= Date.now() - 31 * 24 * 3600 * 1000;
      if (!['confirmed', 'completed'].includes(b.status) || !appointmentEnded(rb) || !recent) return res({ email_sent: false, reason: 'not_past' });
      const r = await requestReview(db, rb, p.display_name ?? 'Ton professionnel', p.email);
      return res({ email_sent: r === 'sent', reason: r === 'sent' ? undefined : r });
    }

    if (input.event === 'loyalty_card') {
      // Explicit provider action: send the client a link to their loyalty card (works without a BLADE account).
      const { data: c } = await db.from('blade_loyalty_cards').select('id,provider_id,client_name,client_email,points,code').eq('id', input.card_id).maybeSingle();
      if (!c) return res({ error: 'Carte introuvable' }, 404);
      const p = await providerOf({ id: c.provider_id });
      if (!p || p.user_id !== user.id || p.status !== 'active') return res({ error: 'Forbidden' }, 403);
      if (!p.opt_auto_emails) return res({ email_sent: false, reason: 'emails_disabled' });
      const { data: prog } = await db.from('blade_loyalty_programs').select('active,name,kind,points_per_visit,points_per_euro,rewards').eq('provider_id', p.id).maybeSingle();
      if (!prog?.active) return res({ email_sent: false, reason: 'program_inactive' });
      const proName = p.display_name ?? 'Ton professionnel';
      const earn = prog.kind === 'visits' ? `${prog.points_per_visit} point${prog.points_per_visit > 1 ? 's' : ''} par visite` : `${Number(prog.points_per_euro)} point${Number(prog.points_per_euro) > 1 ? 's' : ''} par euro dépensé`;
      const rewards = (prog.rewards as { label: string; points: number }[] ?? []).map(r => [r.label, `${r.points} point${r.points > 1 ? 's' : ''}`] as [string, string]);
      // Logo du pro : lien signé (bucket privé) de 30 jours : passé ce délai, l'email affiche le nom du pro à la place.
      const { data: page } = await db.from('blade_provider_pages').select('logo_path').eq('provider_id', p.id).maybeSingle();
      const logoPath = typeof page?.logo_path === 'string' && page.logo_path.startsWith(`${p.id}/`) ? page.logo_path : null;
      const logoUrl = logoPath ? (await db.storage.from('blade-provider-media').createSignedUrl(logoPath, 60 * 60 * 24 * 30)).data?.signedUrl ?? null : null;
      const card = loyaltyCardHtml({ proName, programName: prog.name, clientName: c.client_name, points: c.points, rewards: (prog.rewards as { label: string; points: number }[] ?? []), earn: `Tu gagnes ${earn}.`, logoUrl });
      const sent = await sendEmail([c.client_email], `BLADE — ${proName} t'offre une carte de fidélité`,
        layout(`Ta carte de fidélité ${proName}`, `<p>Bonjour ${esc(c.client_name)},</p><p>${esc(proName)} t'offre sa carte « ${esc(prog.name)} » : tu gagnes ${esc(earn)}.</p>${card}${rewards.length ? `<p style="margin-bottom:0">Récompenses :</p>${detailRows(rewards)}` : ''}<p>Montre le QR code de ta carte à chaque passage pour cumuler tes points. Pour la retrouver dans ton espace BLADE, connecte-toi avec cette adresse email.</p>`,
          { label: 'Voir ma carte', url: `${BLADE_SITE}/fidelite/${c.code}` }), undefined, p.email ?? undefined);
      if (sent) await db.from('blade_loyalty_cards').update({ sent_at: new Date().toISOString() }).eq('id', c.id);
      return res({ email_sent: sent });
    }

    // offer_reply
    const { data: reply } = await db.from('blade_offer_replies').select('id,author_id,author_name,body,notified_at,blade_offers(id,title,author_id)').eq('id', input.reply_id).maybeSingle();
    if (!reply || reply.author_id !== user.id) return res({ error: 'Forbidden' }, 403);
    if (reply.notified_at) return res({ email_sent: true, duplicate: true });
    const offer = reply.blade_offers as unknown as { title: string; author_id: string } | null;
    if (!offer || offer.author_id === user.id) return res({ email_sent: false, reason: 'self' });
    const author = await providerOf({ user_id: offer.author_id });
    if (!author?.email || author.status !== 'active') return res({ email_sent: false, reason: 'no_recipient' });
    if (!author.opt_auto_emails) return res({ email_sent: false, reason: 'emails_disabled' });
    const sent = await sendEmail([author.email], `BLADE — Nouveau message : ${offer.title}`,
      layout('Nouveau message sur ton annonce', `<p><strong>${esc(reply.author_name)}</strong> a répondu à « ${esc(offer.title)} » :</p><blockquote style="border-left:3px solid #0a0a0a;margin:12px 0;padding-left:12px">${esc(reply.body)}</blockquote>`,
        { label: 'Répondre', url: `${BLADE_SITE}/pro/chat` }), `blade-reply-${reply.id}`);
    if (sent) await db.from('blade_offer_replies').update({ notified_at: new Date().toISOString() }).eq('id', reply.id);
    return res({ email_sent: sent });
  } catch {
    console.error('blade-notify error', input.event);
    return res({ error: 'Service indisponible' }, 500);
  }
});
