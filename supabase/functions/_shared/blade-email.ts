// Shared BLADE email helpers: black & white layout, HTML escaping, Resend delivery.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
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

export function detailRows(rows: [string, string][]) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin:16px 0;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #f0f0f0;color:#737373;width:40%">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #f0f0f0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>`;
}

/** Version texte brut d'un email HTML : les messageries pénalisent les emails sans partie texte. */
export function htmlToText(html: string) {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => `${label.replace(/<[^>]+>/g, '').trim()} : ${href}`)
    .replace(/<\/td>\s*<td[^>]*>/gi, ' : ')
    .replace(/<br\s*\/?>|<\/(p|h1|h2|h3|tr|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter((l, i, a) => l || (i > 0 && a[i - 1])).join('\n').trim();
}

export async function sendEmail(to: string[], subject: string, html: string, idempotencyKey?: string, replyTo?: string, extraHeaders?: Record<string, string>): Promise<boolean> {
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
  if (!r?.ok) { console.error('Resend failed', r?.status, await r?.text().catch(() => '')); return false; }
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
