// Seuls les liens BLADE autonomes sont cliquables.
export function splitAnnouncement(text: string) {
  return text.split(/(?<![^\s(«])((?:https:\/\/blade-hairstyle\.com\/)[^\s<>"'«»]*[^\s<>"'«».,;:!?)])/gu)
    .map((text, i) => ({ text, link: i % 2 === 1 })).filter(part => part.text);
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function announcementEmail({ name, title, body }: { name: string; title: string; body: string }, site: string) {
  const paragraphs = body.replace(/\r\n?/g, '\n').split(/\n{2,}/).map(block => {
    const content = splitAnnouncement(block).map(part => {
      const safe = escapeHtml(part.text);
      return part.link ? `<a href="${safe}">${safe}</a>` : safe.replace(/\n/g, '<br>');
    }).join('');
    return `<p>${content}</p>`;
  }).join('\n');
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#222">
<p>Bonjour ${escapeHtml(name)},</p>
${paragraphs}
<p>À bientôt,<br>L’équipe BLADE</p>
<p style="font-size:12px;color:#777">Tu reçois ce message parce que tu as un compte professionnel BLADE. <a href="${escapeHtml(site)}/pro/profil" style="color:#777">Ne plus recevoir ces rappels</a></p>
</body></html>`;
  return { subject: title.replace(/[\r\n]+/g, ' '), html };
}
