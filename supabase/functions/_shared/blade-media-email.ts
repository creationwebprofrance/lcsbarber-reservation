type Comment = { author: string; path: string; body: string };
type Digest = { people: number; yesterday: boolean; items: { path: string; likes: number }[] };

const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const link = (href: string) => `<a href="${escapeHtml(href)}">${escapeHtml(href)}</a>`;
const url = (base: string, path: string) => link(base + '/videos?v=' + encodeURIComponent(path));

export function mediaEmail(base: string, data: Comment | Digest) {
  let subject: string, content: string;
  if ('author' in data) {
    const author = data.author.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || 'Un membre';
    subject = author + ' a commenté ta vidéo';
    const excerpt = Array.from(data.body).slice(0, 280).join('');
    content = `<p>« ${escapeHtml(excerpt)} »</p><p>Voir ta vidéo<br>${url(base, data.path)}</p>`;
  } else {
    subject = data.people === 1 ? '1 personne a aimé tes vidéos' : `${data.people} personnes ont aimé tes vidéos`;
    if (data.yesterday) subject += ' hier';
    content = data.items.slice(0, 5).map(({ path, likes }, index) =>
      `Vidéo ${index + 1} · ${likes} ${likes === 1 ? 'like' : 'likes'} — ${url(base, path)}`).join('<br>');
  }
  const settings = base + '/connexion?espace=pro&next=' + encodeURIComponent('/blade/pro/emails');
  return { subject, html: `<!doctype html><html lang="fr"><body style="font-family:Arial,sans-serif;font-size:15px;line-height:1.55;color:#222">
<p>${escapeHtml(subject)}</p>
${content}
<p>Pour désactiver les e-mails de likes et de commentaires, ouvre tes réglages et décoche « E-mails likes et commentaires ».<br>${link(settings)}</p>
</body></html>` };
}
