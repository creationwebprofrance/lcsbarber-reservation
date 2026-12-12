// Digital loyalty cards: provider program + cards, client cards, public card link.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { BladeButton, EmptyState, Modal, PageHeading, Section, Plus } from './common';
import { Field, ProviderPage, Status } from './provider';
import { getMyLoyaltyUsage, useSession, type ProviderClient } from './data';
import { pageOf, usePublicPage } from './customization-data';
import { availableRewards, codeFromScan, fill, lastUndoable, matchClients, nextReward, pointsForAmount, shortId, UNDO_PREFIX, type Reward } from './customization-model';
import { addPoints, cardLink, findCard, googleWalletLink, syncWallet, syncWalletProgram, issueCard, loyaltyOverview, myCards, publicCard, redeemReward, saveProgram, scanLink, sendCardEmail, useAsync, useMediaUrls, type CardRow, type LoyaltyCard, type LoyaltyEvent, type LoyaltyProgram } from './customization-data';
import { BrandLogo, BrandScope } from './brand';
import { Nfc, RotateCcw } from 'lucide-react';
import { nfcErrorText, nfcSupported, readNfcUrl, writeNfcUrl } from './nfc';
import { PlanGate } from './plan';
import { PreferenceControls, useBladePreferences } from './preferences';
import type { TextKey } from './translations';
import { CARD_DESIGNS, DESIGNS, PROGRAM_TEMPLATES, designOf, templateRewards, type CardDesign, type ProgramTemplate } from './loyalty-templates-model';

/** Cartes utilisées et limite du plan (50 en Pro, null en Premium) ; le serveur refuse la 51e carte en Pro. */
function LoyaltyQuota({ refresh }: { refresh: number }) {
  const usage = useAsync(() => getMyLoyaltyUsage(), [refresh]);
  const u = usage.data;
  if (!u || u.limit === null || u.limit === 0) return null;
  const full = u.used >= u.limit;
  return <p className="blade-note" role="status"><strong>{u.used} carte{u.used > 1 ? 's' : ''} sur {u.limit}</strong> avec le plan Pro.{full ? ' Limite atteinte : tes clients actuels gardent leur carte.' : ''} Cartes illimitées avec le plan <Link className="blade-text-link" to="/blade/pro/abonnement?plan=premium">Premium</Link>.</p>;
}

const when = (iso: string, lang = 'fr') => new Date(iso).toLocaleDateString(lang === 'fr' ? 'fr-FR' : lang, { day: 'numeric', month: 'short', year: 'numeric' });
const errText = (e: unknown) => e instanceof Error ? e.message : 'Action impossible. Réessaie.';
// iPhone / iPad (y compris iPad en mode « ordinateur ») : Safari n'a pas de Web NFC.
const isIos = () => typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const ptsFr = (n: number) => `${n} point${Math.abs(n) > 1 ? 's' : ''}`;

/** Textes de la carte côté client, dans la langue choisie. */
function useCardText() {
  const { t, language } = useBladePreferences();
  const pts = (n: number) => `${n} ${(language === 'fr' ? Math.abs(n) > 1 : Math.abs(n) !== 1) ? t('loyPoints') : t('loyPoint')}`;
  const tf = (key: TextKey, vars: Record<string, string | number>) => fill(t(key), vars);
  // Libellés écrits en français par le serveur (Visite, Dépense de…, Récompense : …) : traduits à l'affichage.
  const event = (e: LoyaltyEvent) => {
    const label = e.label ?? e.kind;
    if (e.kind === 'visit') return t('loyEvVisit');
    if (label.startsWith('Dépense de ')) return `${t('loyEvAmount')} ${label.slice(11)}`;
    if (label.startsWith('Récompense : ')) return `${t('loyEvReward')} ${label.slice(13)}`;
    if (label.startsWith(UNDO_PREFIX)) return `${t('loyEvUndo')} ${label.slice(UNDO_PREFIX.length)}`;
    return label;
  };
  return { t, tf, pts, event, language };
}

/** Texte traduit avec **gras**. */
const rich = (s: string) => s.split('**').map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>);

/** Garder la carte sur l'écran d'accueil : remplace une carte physique, sans appli ni NFC. */
function KeepOnPhone({ open = false }: { open?: boolean }) {
  const { t } = useBladePreferences();
  const ios = isIos();
  return <details className="blade-loyalty-details" open={open}><summary>{t('loyKeepTitle')}</summary>
    <p className="blade-note">{t('loyKeepText')}</p>
    {ios ? <ol className="blade-note"><li>{rich(t('loyIos1'))}</li><li>{rich(t('loyIos2'))}</li></ol>
      : <ol className="blade-note"><li>{rich(t('loyAndroid1'))}</li><li>{rich(t('loyAndroid2'))}</li></ol>}
  </details>;
}

/** Écrire une carte NFC sans Web NFC (iPhone, Safari, Firefox) : appli gratuite NFC Tools. */
function NfcWithoutChrome({ link }: { link: string }) {
  const ios = isIos();
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { window.prompt('Copie ce lien :', link); } };
  return <details className="blade-loyalty-details"><summary><Nfc size={16} aria-hidden="true"/> Préparer une carte NFC {ios ? 'avec un iPhone' : 'sans Chrome Android'}</summary>
    <ol className="blade-note">
      <li><BladeButton onClick={copy}>{copied ? 'Lien copié' : 'Copier le lien de la carte'}</BladeButton></li>
      <li>Installe l’appli gratuite <strong>NFC Tools</strong> ({ios ? 'App Store' : 'Play Store'}).</li>
      <li>Dans NFC Tools : <strong>Écrire</strong> → <strong>Ajouter un enregistrement</strong> → <strong>URL / URI</strong>, colle le lien, puis <strong>Écrire</strong>.</li>
      <li>Approche la carte NFC {ios ? 'du haut de ton iPhone' : 'du dos du téléphone'}.</li>
    </ol>
    <p className="blade-note">Ensuite, il suffit d’approcher la carte d’un iPhone (XS ou plus récent) ou d’un Android avec le NFC activé : la carte du client s’ouvre, sans appli.</p>
  </details>;
}


/** « Ajouter à Google Wallet » : affiché seulement si le serveur renvoie un lien signé (Google Wallet configuré), et pas sur iPhone. */
function GoogleWalletButton({ code }: { code: string }) {
  const { t, language } = useBladePreferences();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (isIos()) return;
    let live = true;
    void googleWalletLink(code).then(u => { if (live) setUrl(u); }).catch(() => undefined);
    return () => { live = false; };
  }, [code]);
  if (!url) return null;
  // Bouton officiel Google (consignes de marque : fichier fourni par Google, non modifié, 48 px de haut au moins, 8 px d'espace libre).
  const file = language === 'en' ? 'enUS' : language === 'es' ? 'esES' : 'frFR';
  return <a className="blade-wallet-button" href={url} target="_blank" rel="noopener noreferrer"><img src={`/blade/wallet/google-wallet-${file}.svg`} alt={t('loyGoogleWallet')} height={48}/></a>;
}

/** The card as the client sees it (client space and public link). */
export function LoyaltyCardView({ card, showQr = true }: { card: LoyaltyCard; showQr?: boolean }) {
  const { t, tf, pts, event, language } = useCardText();
  const urls = useMediaUrls([card.logo_path]);
  const rewards = card.program.rewards ?? [];
  const next = nextReward(card.points, rewards);
  const ready = card.program.active ? availableRewards(card.points, rewards) : [];
  // Tampons quand l'objectif est court (12 au plus) ; sinon la barre de progression.
  const goal = next?.reward.points ?? Math.max(0, ...rewards.map(r => r.points));
  const stamps = Number.isInteger(goal) && goal > 0 && goal <= 12 ? goal : 0;
  const perEuro = Number(card.program.points_per_euro);
  const earn = card.program.kind === 'visits' ? tf('loyEarnVisit', { n: pts(card.program.points_per_visit) })
    : tf('loyEarnEuro', { n: `${perEuro.toLocaleString(language)} ${perEuro > 1 ? t('loyPoints') : t('loyPoint')}` });
  const design = DESIGNS[designOf(card.program.design)];
  return <BrandScope accent={card.accent_color} font={card.font_key}>
    <article className={`blade-loyalty-card blade-card-${design.key}`} style={design.texture ? { backgroundImage: `url(${design.texture})` } : undefined} aria-label={tf('loyCardOf', { name: card.provider_name })}>
      <div className="blade-loyalty-head"><BrandLogo url={card.logo_path ? urls[card.logo_path] : undefined} name={card.provider_name}/><div><h3>{card.provider_name}</h3><small>{card.program.name} · {card.client_name}</small></div></div>
      <p><span key={card.points} className="blade-loyalty-points blade-bump">{card.points}</span>{stamps ? <span className="blade-loyalty-goal"> / {stamps}</span> : null} {stamps > 1 || card.points > 1 || (language !== 'fr' && card.points !== 1) ? t('loyPoints') : t('loyPoint')}</p>
      {!card.program.active && <p>{t('loyPaused')}</p>}
      {ready.length > 0 && <p className="blade-loyalty-ready" role="status"><strong>{tf('loyCanGet', { reward: ready.map(r => r.label).join(', '), name: card.provider_name })}</strong></p>}
      {stamps > 0 && <div className="blade-loyalty-stamps" aria-hidden="true">{Array.from({ length: stamps }, (_, i) => <span key={i} className={i < card.points ? 'on' : ''} style={{ '--i': i } as CSSProperties}/>)}</div>}
      {next && <>{!stamps && <div className="blade-loyalty-progress" aria-hidden="true"><span style={{ width: `${next.pct}%` }}/></div>}<small>{tf('loyMissing', { n: pts(next.missing), reward: next.reward.label })}</small></>}
      {rewards.length > 0 && <ul className="blade-loyalty-rewards">{rewards.map(r => <li key={r.id}><span>{r.label}</span><strong>{r.points} {t('loyPts')}{card.points >= r.points ? ` · ${t('loyAvailable')}` : ''}</strong></li>)}</ul>}
      <div className="blade-loyalty-foot"><small>{earn}</small><img src={design.light ? '/blade/logo-black.png' : '/blade/logo-white.png'} alt="BLADE" draggable={false}/></div>
      {showQr && <><div className="blade-loyalty-qr"><QRCodeSVG value={scanLink(card.code)} size={168} marginSize={1} title={t('loyQrTitle')}/></div><small className="blade-center">{tf('loyShowQr', { name: card.provider_name })}</small></>}
    </article>
    {showQr && card.program.active && <GoogleWalletButton code={card.code}/>}
    {card.events.length > 0 && <details className="blade-loyalty-details"><summary>{t('loyHistory')}</summary><ul className="blade-loyalty-history">{card.events.map((e, i) => <li key={i}><span>{event(e)}<small>{when(e.created_at, language)}</small></span><strong>{e.delta > 0 ? `+${e.delta}` : e.delta}</strong></li>)}</ul></details>}
  </BrandScope>;
}

export function ClientLoyalty() {
  const { t } = useBladePreferences();
  const { session, ready } = useSession();
  const state = useAsync(() => session ? myCards() : Promise.resolve([] as LoyaltyCard[]), [session?.user.id]);
  return <><PageHeading title={t('loyMyCards')} description={t('loyMyCardsLead')}/>
    {!ready || state.loading ? <p role="status">{t('loading')}</p> : !session ? <EmptyState icon="user" title={t('loySignInTitle')} action={<BladeButton asChild variant="default"><Link to="/blade/connexion?espace=client">{t('loySignIn')}</Link></BladeButton>}/>
      : state.error ? <Status error={state.error}/> : !state.data?.length ? <EmptyState icon="gift" title={t('loyNone')} description={t('loyNoneText')}/>
      : <div className="blade-loyalty-grid">{state.data.map(c => <div key={c.id} className="blade-loyalty-item"><LoyaltyCardView card={c}/><Link className="blade-text-link" to={`/blade/fidelite/${c.code}`}>{t('loyOpenAlone')}</Link></div>)}</div>}</>;
}

export function PublicLoyaltyCard() {
  const { t } = useBladePreferences();
  const { code } = useParams();
  const { isPro } = useSession();
  const clean = codeFromScan(code ?? '');
  const state = useAsync(() => publicCard(codeFromScan(code ?? '') ?? ''), [code]);
  const standalone = typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches;
  // Titre d'onglet court au nom du pro : c'est aussi le nom proposé pour l'icône d'écran d'accueil.
  const provider = state.data?.provider_name;
  useEffect(() => {
    if (state.loading) return;
    document.title = provider ? `${fill(t('loyCardOf'), { name: provider })} | BLADE` : `${t('loyNotFound')} | BLADE`;
  }, [state.loading, provider, t]);
  return <div className="blade-app"><main className="blade-main">
    <div className="blade-loyalty-top"><BladeButton asChild><Link to="/blade">BLADE</Link></BladeButton><PreferenceControls/></div>
    <PageHeading title={t('loyMyCard')}/>
    {state.loading ? <p role="status">{t('loading')}</p> : !state.data ? <EmptyState icon="gift" title={t('loyNotFound')} description={t('loyNotFoundText')}/>
      : <div className="blade-loyalty-grid"><LoyaltyCardView card={state.data}/></div>}
    {state.data && isPro && clean && <p className="blade-note">{t('loyProHint')} <BladeButton asChild variant="default"><Link to={`/blade/pro/fidelite?carte=${clean}`}>{t('loyProAdd')}</Link></BladeButton></p>}
    {state.data && !standalone && <KeepOnPhone open/>}
    {state.data && <p className="blade-note">{t('loyFindLater')} <Link className="blade-text-link" to="/blade/connexion?espace=client">{t('loySignIn')}</Link></p>}
  </main></div>;
}

// ---------------- Provider ----------------
export function ProLoyalty() { return <ProviderPage title="Fidélité">{data => <PlanGate need="pro" feature="La carte de fidélité"><LoyaltyBody clients={data.clients} providerId={data.provider_id}/></PlanGate>}</ProviderPage>; }

function LoyaltyBody({ clients, providerId }: { clients: ProviderClient[]; providerId: string }) {
  const [refresh, setRefresh] = useState(0);
  const ov = useAsync(() => loyaltyOverview(), [refresh]);
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<LoyaltyCard | null>(null);
  const [findError, setFindError] = useState('');
  const [q, setQ] = useState('');
  const cardRef = useRef<HTMLDivElement>(null);
  const open = async (code: string) => { setFindError(''); try { setSelected(await findCard(code)); } catch (e) { setFindError(errText(e)); } };
  useEffect(() => { const c = codeFromScan(params.get('carte') ?? ''); if (c) void open(c); }, [params]);
  // Une carte vient de s'ouvrir (scan, liste ou création) : on l'amène à l'écran.
  useEffect(() => { if (selected) cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [selected?.id]);
  if (ov.loading && !ov.data) return <p role="status">Chargement…</p>;
  if (ov.error) return <Status error={ov.error}/>;
  const program = ov.data?.program ?? null;
  const allCards = ov.data?.cards ?? [];
  const cards = allCards.filter(c => `${c.client_name} ${c.client_email}`.toLowerCase().includes(q.toLowerCase()));
  const firstReward = Math.min(...(program?.rewards ?? []).map(r => r.points).filter(p => p > 0));
  const programForm = <Section key="program" title="Ma carte fidélité"><ProgramForm program={program} providerId={providerId} onSaved={() => setRefresh(n => n + 1)}/></Section>;
  const updated = (c: LoyaltyCard) => { setSelected(c); setRefresh(n => n + 1); };
  return <>
    {!program?.active && programForm}
    {selected && <div ref={cardRef} className="blade-scroll-anchor"><Section title={`Carte de ${selected.client_name}`} action={<BladeButton onClick={() => { setSelected(null); setParams({}); }}>Fermer</BladeButton>}><CardActions card={selected} onChange={updated}/></Section></div>}
    {program?.active && <>
      <div className="blade-two-columns">
        <Section title="Scanner une carte"><ScanPanel onCode={open}/><Status error={findError}/></Section>
        <Section title="Offrir une carte"><LoyaltyQuota refresh={refresh}/><IssueForm clients={clients} cards={allCards} onIssued={c => updated(c)} onOpen={open}/></Section>
      </div>
      <Section title={`Cartes offertes (${allCards.length})`}>
        <label className="blade-search"><input type="search" aria-label="Rechercher une carte" placeholder="Rechercher un client" value={q} onChange={e => setQ(e.target.value)}/></label>
        {cards.length ? <div className="blade-provider-list">{cards.map(c => <article key={c.id}><div><h3>{c.client_name}</h3><p>{c.client_email}</p><small>{c.sent_at ? `Email envoyé le ${when(c.sent_at)}` : 'Email non envoyé'}</small>{c.points >= firstReward && <small className="blade-reward-badge">Récompense disponible</small>}</div><strong>{c.points} pts</strong><BladeButton onClick={() => open(c.code)}>Ouvrir</BladeButton></article>)}</div>
          : <EmptyState icon="gift" title="Aucune carte" description="Offre ta première carte à un client." compact/>}
      </Section>
      {programForm}
    </>}
  </>;
}

/** Aperçu en direct de la carte, avec le nom, la couleur et le logo du profil public. */
function CardPreview({ providerId, program, points }: { providerId: string; program: LoyaltyProgram; points: number }) {
  const page = usePublicPage(providerId);
  const p = page.data ? pageOf(page.data) : null;
  const card: LoyaltyCard = { id: 'apercu', code: '0'.repeat(64), points, client_name: 'Camille', client_email: null, sent_at: null, provider_id: providerId,
    provider_name: page.data?.name ?? 'Ton salon', accent_color: p?.accent_color ?? '#4B342B', font_key: p?.font_key ?? 'classique', logo_path: p?.logo_path ?? null, program, events: [] };
  return <div className="blade-card-preview" aria-label="Aperçu de la carte"><LoyaltyCardView card={card} showQr={false}/></div>;
}

/** Choix de l'apparence : une vignette par modèle. */
function DesignPicker({ value, onChange }: { value: CardDesign; onChange: (d: CardDesign) => void }) {
  return <div className="blade-design-picker" role="radiogroup" aria-label="Apparence de la carte">
    {CARD_DESIGNS.map(k => { const d = DESIGNS[k]; return <button key={k} type="button" role="radio" aria-checked={value === k} className={`blade-design-option ${value === k ? 'active' : ''}`} onClick={() => onChange(k)}>
      <span className={`blade-design-swatch blade-card-${k}`} style={d.texture ? { backgroundImage: `url(${d.texture})` } : undefined} aria-hidden="true"/>
      <strong>{d.label}</strong><small>{d.hint}</small>
    </button>; })}
  </div>;
}

export function ProgramForm({ program, providerId, onSaved }: { program: LoyaltyProgram | null; providerId: string; onSaved: () => void }) {
  const [active, setActive] = useState(program?.active ?? true);
  const [name, setName] = useState(program?.name ?? 'Carte fidélité');
  const [kind, setKind] = useState<'visits' | 'euros'>(program?.kind ?? 'visits');
  const [ppv, setPpv] = useState(String(program?.points_per_visit ?? 1));
  const [ppe, setPpe] = useState(String(program?.points_per_euro ?? 1));
  const [rewards, setRewards] = useState<Reward[]>(program?.rewards?.length ? program.rewards : [{ id: shortId('r'), label: 'Coupe offerte', points: 10 }]);
  const [design, setDesign] = useState<CardDesign>(designOf(program?.design));
  const applyTemplate = (t: ProgramTemplate) => {
    const filled = !!program?.rewards?.length || rewards.some(r => r.label.trim() && r.label !== 'Coupe offerte');
    if (filled && !confirm(`Remplacer le nom, les points et les récompenses par le modèle « ${t.label} » ? Rien n’est enregistré tant que tu ne cliques pas sur Enregistrer.`)) return;
    setName(t.name); setKind(t.kind); setPpv(String(t.points_per_visit)); setPpe(String(t.points_per_euro)); setRewards(templateRewards(t)); setDesign(t.design);
    setMessage(`Modèle « ${t.label} » appliqué : ajuste si besoin, puis enregistre.`); setError('');
  };
  const draft: LoyaltyProgram = { active, name: name.trim() || 'Carte fidélité', kind, points_per_visit: Number(ppv) || 1, points_per_euro: Number(ppe.replace(',', '.')) || 1,
    rewards: rewards.filter(r => r.label.trim()).map(r => ({ ...r, points: Math.round(Number(r.points)) || 1 })), design };
  const goal = Math.min(...draft.rewards.map(r => r.points).filter(n => n > 0), 10);
  const previewPoints = Math.max(0, Math.min(Math.round(goal * 0.6), goal - 1));
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const setR = (i: number, patch: Partial<Reward>) => setRewards(r => r.map((x, j) => j === i ? { ...x, ...patch } : x));
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setMessage('');
    try {
      await saveProgram({ active, name: name.trim(), kind, points_per_visit: Number(ppv), points_per_euro: Number(ppe.replace(',', '.')), rewards: rewards.map(r => ({ ...r, label: r.label.trim(), points: Math.round(Number(r.points)) })), design });
      setMessage(active ? 'Carte fidélité enregistrée et active.' : 'Carte fidélité enregistrée (en pause).'); onSaved(); syncWalletProgram();
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  }
  return <form className="blade-local-form" onSubmit={submit}>
    <div className="blade-card-editor">
      <div className="blade-card-editor-main">
        <h3>Partir d’un modèle</h3>
        <div className="blade-template-list">{PROGRAM_TEMPLATES.map(t => <button key={t.key} type="button" className="blade-choice" onClick={() => applyTemplate(t)}><strong>{t.label}</strong><small>{t.summary}</small></button>)}</div>
        <h3>Apparence</h3>
        <DesignPicker value={design} onChange={setDesign}/>
      </div>
      <div className="blade-card-editor-side"><h3>Aperçu</h3><CardPreview providerId={providerId} program={draft} points={previewPoints}/><small className="blade-note">Le nom, la couleur et le logo viennent de ta <Link className="blade-text-link" to="/blade/pro/personnalisation">personnalisation</Link>.</small></div>
    </div>
    <h3>Points et récompenses</h3>
    <p className="blade-note">Choisis comment tes clients gagnent des points et ce qu’ils peuvent obtenir.</p>
    <div className="blade-fields"><Field label="Nom de la carte" value={name} onChange={setName} required/></div>
    <div className="blade-choices" role="group" aria-label="Système de points">
      <button type="button" className={`blade-choice ${kind === 'visits' ? 'active' : ''}`} aria-pressed={kind === 'visits'} onClick={() => setKind('visits')}><strong>Par visite</strong><small>Le client gagne des points à chaque passage</small></button>
      <button type="button" className={`blade-choice ${kind === 'euros' ? 'active' : ''}`} aria-pressed={kind === 'euros'} onClick={() => setKind('euros')}><strong>Par euro dépensé</strong><small>Le client gagne des points selon le montant payé</small></button>
    </div>
    <div className="blade-fields">{kind === 'visits' ? <Field label="Points par visite" type="number" value={ppv} onChange={setPpv} required/> : <Field label="Points par euro dépensé" type="number" value={ppe} onChange={setPpe} required/>}</div>
    <h3>Récompenses</h3>
    {rewards.map((r, i) => <div key={r.id} className="blade-reward-row">
      <Field label="Récompense" value={r.label} onChange={v => setR(i, { label: v })} required/>
      <Field label="Points nécessaires" type="number" value={String(r.points)} onChange={v => setR(i, { points: Number(v) })} required/>
      <BladeButton aria-label={`Supprimer ${r.label || 'la récompense'}`} onClick={() => setRewards(x => x.filter(y => y.id !== r.id))}>Supprimer</BladeButton>
    </div>)}
    <BladeButton disabled={rewards.length >= 8} onClick={() => setRewards(r => [...r, { id: shortId('r'), label: '', points: 20 }])}><Plus size={16}/>Ajouter une récompense</BladeButton>
    <label className="blade-checkbox"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)}/>Carte active (les clients peuvent gagner et utiliser des points)</label>
    <Status error={error} message={message}/>
    <BladeButton type="submit" variant="default" disabled={busy}>{busy ? 'Enregistrement…' : 'Enregistrer ma carte fidélité'}</BladeButton>
  </form>;
}

function IssueForm({ clients, cards, onIssued, onOpen }: { clients: ProviderClient[]; cards: CardRow[]; onIssued: (c: LoyaltyCard) => void; onOpen: (code: string) => void }) {
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [send, setSend] = useState(true);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const cardOf = (mail: string) => cards.find(c => (c.client_email ?? '').toLowerCase() === mail.trim().toLowerCase());
  const matches = matchClients(search, clients);
  const pick = (c: ProviderClient) => {
    setSearch(''); setError('');
    const existing = cardOf(c.email);
    if (existing) { setMessage(`${existing.client_name} a déjà une carte (${ptsFr(existing.points)}) : elle est ouverte.`); onOpen(existing.code); return; }
    setName(c.name); setEmail(c.email); setMessage('');
  };
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(''); setMessage('');
    const existing = cardOf(email);
    if (existing) { setMessage(`${existing.client_name} a déjà une carte (${ptsFr(existing.points)}) : elle est ouverte.`); setName(''); setEmail(''); onOpen(existing.code); return; }
    setBusy(true);
    try {
      const card = await issueCard(email, name);
      let note = 'Carte prête.';
      if (send) { const r = await sendCardEmail(card.id); note = r === 'sent' ? `Carte envoyée à ${card.client_email}.` : r === 'disabled' ? 'Carte prête. Les emails automatiques sont désactivés pour ton compte : copie le lien de la carte pour le partager.' : 'Carte prête, mais l’email n’a pas pu partir. Copie le lien de la carte.'; }
      setMessage(note); setName(''); setEmail(''); onIssued(card);
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  }
  return <form className="blade-local-form" onSubmit={submit}>
    {clients.length > 0 && <div className="blade-client-search">
      <label className="blade-field"><span>Chercher un client existant</span><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Nom ou email" autoComplete="off"/></label>
      {search.trim() && (matches.length ? <ul className="blade-client-picks">{matches.map(c => { const has = cardOf(c.email); return <li key={c.id}><button type="button" onClick={() => pick(c)}><strong>{c.name}</strong><small>{c.email}{has ? ` · déjà une carte (${has.points} pts) : l’ouvrir` : ''}</small></button></li>; })}</ul>
        : <p className="blade-note">Aucun client trouvé : remplis le nom et l’email ci-dessous.</p>)}
    </div>}
    <div className="blade-fields"><Field label="Nom du client" value={name} onChange={setName} required/><Field label="Email du client" type="email" value={email} onChange={setEmail} required/></div>
    <label className="blade-checkbox"><input type="checkbox" checked={send} onChange={e => setSend(e.target.checked)}/>Envoyer la carte par email (même sans compte BLADE)</label>
    <Status error={error} message={message}/>
    <BladeButton type="submit" variant="default" disabled={busy}>{busy ? 'Création…' : 'Offrir la carte'}</BladeButton>
  </form>;
}

function CardActions({ card, onChange }: { card: LoyaltyCard; onChange: (c: LoyaltyCard) => void }) {
  const p = card.program;
  const [amount, setAmount] = useState(''); const [adjust, setAdjust] = useState(''); const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const [, tick] = useState(0);
  // Le bouton « Annuler » disparaît tout seul à la fin du délai.
  useEffect(() => { const id = window.setInterval(() => tick(n => n + 1), 30_000); return () => clearInterval(id); }, []);
  const run = async (fn: () => Promise<LoyaltyCard>, ok: (c: LoyaltyCard) => string) => {
    setBusy(true); setError(''); setMessage('');
    try { const c = await fn(); onChange(c); setMessage(ok(c)); syncWallet(c.code); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const value = Number(amount.replace(',', '.'));
  const preview = pointsForAmount(value, Number(p.points_per_euro));
  const rewards = p.rewards ?? [];
  const ready = availableRewards(card.points, rewards);
  const later = [...rewards].filter(r => !ready.includes(r)).sort((a, b) => a.points - b.points);
  const undo = lastUndoable(card.events);
  const redeem = (r: Reward) => { if (confirm(`Utiliser « ${r.label} » (−${r.points} points) ?`)) void run(() => redeemReward(card.id, r.id), c => `« ${r.label} » utilisée. Reste ${ptsFr(c.points)}.`); };
  const cancel = () => {
    if (!undo) return;
    const after = card.points - undo.delta;
    if (after < 0) { setError('Annulation impossible : le solde deviendrait négatif.'); return; }
    if (confirm(`Annuler « ${undo.label} » (${undo.delta > 0 ? '−' : '+'}${Math.abs(undo.delta)}) ? Le solde passera à ${ptsFr(after)}.`))
      void run(() => addPoints(card.id, 'manual', { points: -undo.delta, label: `${UNDO_PREFIX}${undo.label}`.slice(0, 80) }), c => `« ${undo.label} » annulée : ${ptsFr(c.points)}.`);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(cardLink(card.code)); setMessage('Lien de la carte copié.'); } catch { setMessage(cardLink(card.code)); } };
  return <div className="blade-card-actions">
    <p><span className="blade-loyalty-points">{card.points}</span> points · {card.client_email}</p>
    <Status error={error} message={message}/>
    {ready.length > 0 && <div className="blade-reward-ready"><strong>Récompense disponible</strong><div className="blade-inline">{ready.map(r => <BladeButton key={r.id} variant="default" disabled={busy} onClick={() => redeem(r)}>Utiliser : {r.label} (−{r.points})</BladeButton>)}</div></div>}
    <div className="blade-inline">
      {p.kind === 'visits' ? <BladeButton variant={ready.length ? 'outline' : 'default'} disabled={busy} onClick={() => run(() => addPoints(card.id, 'visit'), c => `Visite ajoutée : ${ptsFr(c.points)}.`)}><Plus size={16}/>Ajouter une visite (+{p.points_per_visit})</BladeButton>
        : <form className="blade-inline" onSubmit={e => { e.preventDefault(); void run(() => addPoints(card.id, 'amount', { amount: value }), c => `Dépense ajoutée : ${ptsFr(c.points)}.`); setAmount(''); }}>
          <Field label="Montant payé (€)" type="number" value={amount} onChange={setAmount} required/>
          <BladeButton type="submit" variant={ready.length ? 'outline' : 'default'} disabled={busy || !(value > 0)}><Plus size={16}/>Ajouter {preview > 0 ? `(+${preview})` : ''}</BladeButton></form>}
      {undo && <BladeButton disabled={busy} onClick={cancel}><RotateCcw size={16}/>Annuler « {undo.label} »</BladeButton>}
    </div>
    {later.length > 0 && <><h3>Prochaines récompenses</h3><ul className="blade-loyalty-history">{later.map(r => <li key={r.id}><span>{r.label}</span><strong>encore {r.points - card.points} pts</strong></li>)}</ul></>}
    <details><summary>Corriger le solde</summary><form className="blade-inline" onSubmit={e => { e.preventDefault(); void run(() => addPoints(card.id, 'manual', { points: Math.trunc(Number(adjust)), label: reason }), c => `Solde corrigé : ${ptsFr(c.points)}.`); setAdjust(''); setReason(''); }}>
      <label className="blade-field"><span>Points (négatif pour retirer)</span><input type="number" step="1" value={adjust} onChange={e => setAdjust(e.target.value)} required/></label>
      <Field label="Raison" value={reason} onChange={setReason}/>
      <BladeButton type="submit" disabled={busy || !Number(adjust)}>Appliquer</BladeButton></form></details>
    <div className="blade-inline">
      <BladeButton disabled={busy} onClick={async () => { setBusy(true); const r = await sendCardEmail(card.id); setBusy(false); setMessage(r === 'sent' ? `Carte envoyée à ${card.client_email}.` : r === 'disabled' ? 'Les emails automatiques sont désactivés pour ton compte : copie le lien.' : 'Email non envoyé. Copie le lien.'); }}>Envoyer par email</BladeButton>
      <BladeButton onClick={copy}>Copier le lien de la carte</BladeButton>
      {nfcSupported() && <BladeButton disabled={busy} onClick={async () => { setBusy(true); setError(''); setMessage('Approche la carte NFC du dos du téléphone…'); try { await writeNfcUrl(cardLink(card.code)); setMessage('Carte NFC prête : le client n’a qu’à approcher son téléphone pour voir ses points.'); } catch (e) { setMessage(''); setError(nfcErrorText(e)); } finally { setBusy(false); } }}><Nfc size={16}/>Écrire sur une carte NFC</BladeButton>}
    </div>
    {!nfcSupported() && <NfcWithoutChrome link={cardLink(card.code)}/>}
    {card.events.length > 0 && <><h3>Historique</h3><ul className="blade-loyalty-history">{card.events.map((e, i) => <li key={i}><span>{e.label ?? e.kind}<small>{when(e.created_at)}</small></span><strong>{e.delta > 0 ? `+${e.delta}` : e.delta}</strong></li>)}</ul></>}
  </div>;
}

const cameraAvailable = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
function ScanPanel({ onCode }: { onCode: (code: string) => void }) {
  const [text, setText] = useState(''); const [scan, setScan] = useState(false); const [error, setError] = useState('');
  const [nfc, setNfc] = useState<AbortController | null>(null);
  useEffect(() => () => nfc?.abort(), [nfc]);
  const camera = cameraAvailable();
  const readNfc = async () => {
    const ctrl = new AbortController(); setNfc(ctrl); setError('');
    try { const url = await readNfcUrl(ctrl.signal); const c = codeFromScan(url); if (c) onCode(c); else setError('Cette carte NFC ne contient pas de carte de fidélité BLADE.'); }
    catch (e) { if (!ctrl.signal.aborted) setError(e instanceof Error && !(e instanceof DOMException) ? e.message : nfcErrorText(e)); }
    finally { ctrl.abort(); setNfc(null); }
  };
  return <>
    <p className="blade-note">{camera ? 'Scanne le QR code sur le téléphone du client : sa carte s’ouvre ici, prête pour ajouter des points.' : 'Vise le QR code du client avec l’appareil photo de ton téléphone, ou approche sa carte NFC du haut de ton iPhone : la carte s’ouvre directement, puis touche « Ajouter des points ».'}</p>
    <div className="blade-inline">
      {camera && <BladeButton variant="default" onClick={() => setScan(true)}>Scanner un QR code</BladeButton>}
      {nfcSupported() && (nfc ? <BladeButton onClick={() => nfc.abort()}><Nfc size={16}/>Approche la carte… (annuler)</BladeButton> : <BladeButton variant={camera ? 'outline' : 'default'} onClick={() => void readNfc()}><Nfc size={16}/>Lire une carte NFC</BladeButton>)}
    </div>
    <form className="blade-inline" onSubmit={e => { e.preventDefault(); const c = codeFromScan(text); if (c) { onCode(c); setText(''); setError(''); } else setError('Code ou lien de carte invalide.'); }}>
      <Field label="Ou colle le lien / code de la carte" value={text} onChange={setText}/><BladeButton type="submit">Ouvrir</BladeButton>
    </form>
    <Status error={error}/>
    {scan && <Modal title="Scanner une carte" onClose={() => setScan(false)}><Scanner onCode={c => { setScan(false); onCode(c); }}/></Modal>}
  </>;
}

type Detector = { detect: (s: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type JsQr = (data: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }) => { data: string } | null;
/** Lecture d'un QR dans le flux caméra : BarcodeDetector quand il existe (Chrome Android), sinon jsQR chargé à la demande (iPhone, Firefox, ordinateur). */
async function makeDecoder(): Promise<(v: HTMLVideoElement) => Promise<string[]>> {
  if ('BarcodeDetector' in window) {
    const Ctor = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    const detector = new Ctor({ formats: ['qr_code'] });
    return async v => (await detector.detect(v)).map(f => f.rawValue);
  }
  const jsQR = (await import('jsqr')).default as unknown as JsQr;
  const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return async v => {
    if (!ctx || v.readyState < 2 || !v.videoWidth) return [];
    const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
    canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    return found ? [found.data] : [];
  };
}
function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null); const [error, setError] = useState(''); const [hint, setHint] = useState(''); const cb = useRef(onCode); cb.current = onCode;
  useEffect(() => {
    let stream: MediaStream | null = null; let timer = 0; let stopped = false;
    Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }), makeDecoder()]).then(([s, decode]) => {
      stream = s; if (stopped) { s.getTracks().forEach(t => t.stop()); return; }
      if (video.current) { video.current.srcObject = s; void video.current.play(); }
      const tick = async () => {
        if (stopped || !video.current) return;
        try { const raw = await decode(video.current); if (raw.length && !raw.some(r => codeFromScan(r))) setHint('Ce QR code n’est pas une carte de fidélité BLADE.'); const code = raw.map(r => codeFromScan(r)).find(Boolean); if (code) { cb.current(code); return; } } catch { /* frame not ready */ }
        timer = window.setTimeout(tick, 250);
      };
      void tick();
    }).catch(() => setError('Caméra indisponible. Autorise l’accès à la caméra ou colle le lien de la carte.'));
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); };
  }, []);
  return <>{error ? <Status error={error}/> : <><video ref={video} className="blade-scan-video" muted playsInline autoPlay/><p className="blade-note blade-center">{hint || 'Vise le QR code de la carte du client.'}</p></>}</>;
}
