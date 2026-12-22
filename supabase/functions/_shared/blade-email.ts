// Shared BLADE email helpers: black & white layout, HTML escaping, Resend delivery.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { BLADE_LOGO_CID, BLADE_LOGO_PNG_BASE64 } from './blade-email-logo.ts';

export const BLADE_SENDER = 'BLADE <noreply@blade-hairstyle.com>';
export const BLADE_SITE = 'https://blade-hairstyle.com/blade';

export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));

export function frDate(iso: string) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });
}

export function layout(title: string, bodyHtml: string, cta?: { label: string; url: string }, unsubscribeUrl?: string) {
  const unsub = unsubscribeUrl ? ` <a href="${esc(unsubscribeUrl)}" style="color:#737373">Ne plus recevoir ces emails</a>` : '';
  const button = cta ? `<p style="margin:28px 0 8px"><a href="${esc(cta.url)}" style="background:#0a0a0a;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:600;display:inline-block">${esc(cta.label)}</a></p>` : '';
  return `<!doctype html><html><body style="margin:0;background:#f4f4f4;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#171717">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border:1px solid #e5e5e5;border-radius:16px" cellspacing="0" cellpadding="0">
<tr><td style="padding:22px 28px;border-bottom:1px solid #e5e5e5"><img src="cid:${BLADE_LOGO_CID}" width="160" height="34" alt="BLADE" style="display:block;border:0;outline:none;text-decoration:none;width:160px;height:auto;font-weight:800;letter-spacing:4px;font-size:18px;color:#171717"></td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${esc(title)}</h1>
<div style="font-size:15px;line-height:1.6;color:#262626">${bodyHtml}</div>${button}
</td></tr>
<tr><td style="padding:18px 28px;border-top:1px solid #e5e5e5;font-size:12px;color:#737373">Email automatique envoyé par BLADE. Merci de ne pas répondre directement.${unsub}</td></tr>
</table></td></tr></table></body></html>`;
}

/** Visuel de la carte de fidélité pour un email (variante B : fond brun, encre crème, tampons, logo BLADE).
 *  Tableaux et styles en ligne uniquement, pour les messageries. */
export function loyaltyCardHtml(o: { proName: string; programName: string; clientName: string; points: number; rewards: { label: string; points: number }[]; earn: string; logoUrl?: string | null }) {
  const BROWN = '#4a3529', CREAM = '#f3ede4';
  const pts = Math.max(0, Math.trunc(Number(o.points)) || 0);
  const list = Array.isArray(o.rewards) ? o.rewards : [];
  const sorted = list.filter(r => typeof r?.label === 'string' && Number.isFinite(r.points) && r.points > 0).sort((a, b) => a.points - b.points);
  const next = sorted.find(r => r.points > pts);
  const goal = next?.points ?? (sorted.length ? sorted[sorted.length - 1].points : 0);
  const stamps = Number.isInteger(goal) && goal > 0 && goal <= 12 ? goal : 0;
  const unit = (n: number) => n > 1 ? 'points' : 'point';
  const initial = esc((Array.from(o.proName.trim())[0] ?? 'B').toUpperCase());
  const logo = o.logoUrl
    ? `<img src="${esc(o.logoUrl)}" width="44" height="44" alt="${esc(o.proName)}" style="display:block;width:44px;height:44px;border-radius:22px;object-fit:cover;background:${CREAM};border:0">`
    : `<div style="width:44px;height:44px;line-height:44px;border-radius:22px;background:${CREAM};color:${BROWN};text-align:center;font-weight:700;font-size:18px">${initial}</div>`;
  const stampRow = stamps ? `<tr><td style="padding:10px 0 0"><table role="presentation" cellspacing="0" cellpadding="0"><tr>${Array.from({ length: stamps }, (_, i) =>
    `<td style="padding:0 6px 0 0"><div style="width:16px;height:16px;border-radius:8px;${i < pts ? `background:${CREAM};border:2px solid ${CREAM}` : `border:2px solid #9c8b80`}"></div></td>`).join('')}</tr></table></td></tr>` : '';
  const bar = !stamps && next ? `<tr><td style="padding:10px 0 0"><div style="height:8px;border-radius:4px;background:#6b5649"><div style="height:8px;border-radius:4px;background:${CREAM};width:${Math.max(0, Math.min(100, Math.round(pts / next.points * 100)))}%"></div></div></td></tr>` : '';
  const missing = next ? `Encore ${next.points - pts} ${unit(next.points - pts)} pour « ${esc(next.label)} »` : (sorted.length ? 'Une récompense t’attend : parles-en à ton prochain passage.' : '');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${BROWN}" style="background:${BROWN};color:${CREAM};border-radius:18px;margin:18px 0">
<tr><td style="padding:20px 22px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td width="56" style="width:56px;vertical-align:middle">${logo}</td>
<td style="vertical-align:middle;color:${CREAM}"><div style="font-size:16px;font-weight:700">${esc(o.proName)}</div><div style="font-size:12px;color:#d9cfc4">${esc(o.programName)} · ${esc(o.clientName)}</div></td></tr></table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0">
<tr><td style="padding:16px 0 0;color:${CREAM}"><span style="font-size:40px;font-weight:800;line-height:1">${pts}</span>${stamps ? `<span style="font-size:15px;color:#d9cfc4"> / ${stamps}</span>` : ''} <span style="font-size:15px;color:#d9cfc4">${stamps ? unit(stamps) : unit(pts)}</span></td></tr>
${stampRow}${bar}
${missing ? `<tr><td style="padding:10px 0 0;font-size:13px;color:#d9cfc4">${missing}</td></tr>` : ''}
<tr><td style="padding:16px 0 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td style="font-size:12px;color:#d9cfc4;vertical-align:bottom">${esc(o.earn)}</td>
<td align="right" style="vertical-align:bottom"><img src="https://blade-hairstyle.com/blade/logo-white.png" width="76" height="16" alt="BLADE" style="display:block;width:76px;height:auto;border:0;color:${CREAM};font-size:12px;font-weight:700;letter-spacing:2px"></td>
</tr></table></td></tr>
</table></td></tr></table>`;
}

export function detailRows(rows: [string, string][]) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin:16px 0;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #f0f0f0;color:#737373;width:40%">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #f0f0f0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>`;
}

/** Version texte brut d'un email HTML : les messageries pénalisent les emails sans partie texte. */
export function htmlToText(html: string) {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => label === href ? href : `${label.replace(/<[^>]+>/g, '').trim()} : ${href}`)
    .replace(/<\/td>\s*<td[^>]*>/gi, ' : ')
    .replace(/<br\s*\/?>|<\/(p|h1|h2|h3|tr|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter((l, i, a) => l || (i > 0 && a[i - 1])).join('\n').trim();
}

export async function sendEmail(to: string[], subject: string, html: string, idempotencyKey?: string, replyTo?: string, extraHeaders?: Record<string, string>, throwOnUncertain = false): Promise<boolean> {
  const count = new Set(to.filter(Boolean).map(e => e.toLowerCase())).size;
  if (!count || !Deno.env.get('RESEND_API_KEY')) return false;
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return false;
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await db.rpc('blade_reserve_email_quota', { p_count: count, p_media: false, p_key: idempotencyKey?.slice(0, 256) || null });
  if (error || data !== true) return false;
  return deliver(to, subject, html, idempotencyKey, replyTo, extraHeaders, throwOnUncertain);
}

/** E-mail de changement de plan (contenu : blade-plan-email.ts). */
export function sendPlanEmail(to: string, m: { subject: string; name: string; title: string; body: string; rows: [string, string][] }, idempotencyKey: string) {
  return sendEmail([to], m.subject, layout(m.title, `<p>Bonjour${m.name ? ` ${esc(m.name)}` : ''},</p><p>${m.body}</p>${detailRows(m.rows)}`,
    { label: 'Voir mon abonnement', url: `${BLADE_SITE}/pro/abonnement` }), idempotencyKey);
}

// Exclusivement après blade_claim_media_* qui réserve déjà le destinataire dans la même transaction.
export function sendReservedMedia(email: string, message: { subject: string; html: string }, idempotencyKey?: string) {
  return deliver([email], message.subject, message.html, idempotencyKey);
}

async function deliver(to: string[], subject: string, html: string, idempotencyKey?: string, replyTo?: string, extraHeaders?: Record<string, string>, throwOnUncertain = false) {
  const key = Deno.env.get('RESEND_API_KEY');
  const recipients = [...new Set(to.filter(Boolean).map(e => e.toLowerCase()))];
  if (!key || !recipients.length) return false;
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey.slice(0, 256);
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers,
    body: JSON.stringify({ from: BLADE_SENDER, to: recipients, subject: subject.slice(0, 150), html, text: htmlToText(html), ...(replyTo ? { reply_to: replyTo } : {}), ...(extraHeaders ? { headers: extraHeaders } : {}),
      ...(html.includes(`cid:${BLADE_LOGO_CID}`) ? { attachments: [{ filename: 'blade-logo.png', content: BLADE_LOGO_PNG_BASE64, content_id: BLADE_LOGO_CID }] } : {}) }),
  }).catch(() => null);
  if (throwOnUncertain && (!r || r.status >= 500 || r.status === 408 || r.status === 409)) {
    throw new Error('Envoi non confirmé');
  }
  if (!r?.ok) { console.error('Resend failed', r?.status); return false; }
  return true;
}

export async function superadminEmails(db: SupabaseClient): Promise<string[]> {
  const { data } = await db.from('user_roles').select('user_id').eq('role', 'superadmin');
  const out: string[] = [];
  for (const row of data ?? []) {
    const { data: u } = await db.auth.admin.getUserById(row.user_id);
    if (u?.user?.email) out.push(u.user.email);
  }
  return out;
}
