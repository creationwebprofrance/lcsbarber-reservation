// Pro: customize the public profile and the booking page.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useProData, BladeButton, EmptyState, Section, Tabs, Plus, ArrowRight } from './common';
import { Field, ProviderPage, Status } from './provider';
import { CityField } from './city-field';
import { useMyPlan } from './plan';
import { FONTS, FONT_KEYS, LAYOUTS, LAYOUT_KEYS, PALETTE, isVideoPath, layoutAllowed, layoutOf, moveItem, parseOptions, sectionsOfWidgets, shortId, widgetsOf, type FontKey } from './customization-model';
import { pageOf, uploadMedia, useMediaUrls, useEditablePage, type PageSettings } from './customization-data';
import { GalleryMedia } from './gallery-media';
import { gallerySettings, MAX_MEDIA, uploadBatch } from './media-settings';
import { receives } from './model';
import { BrandScope, BrandLogo, ProviderProfileView, useBrandFont } from './brand';
import { WidgetBoard } from './widget-board';
import { LogoTuner } from './logo-tuner';
import { allowedModes, stepsFor, type BookingModes, type Question, type StepOrder } from '../../supabase/functions/_shared/blade-booking-rules';

export function ProCustomize() { return <ProviderPage title="Personnalisation">{data => <CustomizeBody providerId={data.provider_id}/>}</ProviderPage>; }

const MODE_CHOICES: [BookingModes, string, string][] = [
  ['both', 'Les deux', 'Le client choisit : chez toi ou chez lui'],
  ['domicile', 'Seulement sur place', 'Le client vient chez toi'],
  ['deplacement', 'Seulement à domicile', 'Tu te déplaces chez le client'],
];
const ORDER_CHOICES: StepOrder[] = ['service', 'place', 'date'];
const STEP_NAMES = { service: 'Prestation', place: 'Lieu', date: 'Date', time: 'Horaire', recap: 'Récapitulatif' };
const QUESTION_TYPES: [Question['type'], string][] = [['text', 'Réponse libre'], ['choice', 'Choix dans une liste'], ['yesno', 'Oui / Non']];

function FontSamples() { for (const k of FONT_KEYS) useBrandFont(k); return null; }

function MediaPicker({ label, url, busy, onPick, onRemove }: { label: string; url?: string; busy: boolean; onPick: (f: File) => void; onRemove: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return <div className="blade-media-picker"><strong>{label}</strong>
    {url ? <img src={url} alt=""/> : <div className="blade-media-empty">Aucune image</div>}
    <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ''; }}/>
    <div className="blade-inline"><BladeButton disabled={busy} onClick={() => ref.current?.click()}>{busy ? 'Envoi…' : url ? 'Changer' : 'Ajouter'}</BladeButton>{url && <BladeButton onClick={onRemove}>Retirer</BladeButton>}</div>
  </div>;
}

function CustomizeBody({ providerId }: { providerId: string }) {
  const { saveMyPage } = useProData();
  const [refresh, setRefresh] = useState(0);
  const state = useEditablePage(providerId, refresh);
  const [draft, setDraft] = useState<PageSettings | null>(null);
  const [tab, setTab] = useState('Profil');
  const { data: myPlan } = useMyPlan();
  const [busy, setBusy] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const galleryRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState('');
  const [refusals, setRefusals] = useState<string[]>([]);
  useEffect(() => { if (state.data) { const p = pageOf(state.data); setDraft({ ...p, widgets: widgetsOf(p) }); } }, [state.data]);
  const urls = useMediaUrls(draft ? [draft.logo_path, draft.cover_path, ...draft.gallery_paths] : []);
  if (state.loading && !draft) return <p role="status">Chargement…</p>;
  if (!state.data || !draft) return <EmptyState icon="user" title="Profil indisponible" description={state.error ?? 'Ton compte doit être actif pour personnaliser ton profil.'}/>;
  const name = state.data.name;
  const showSalon = receives(allowedModes(draft.booking_modes));
  const set = (patch: Partial<PageSettings>) => { setDraft(d => d ? { ...d, ...patch } : d); setMessage(''); };
  const setQ = (i: number, patch: Partial<Question>) => set({ custom_questions: draft.custom_questions.map((q, j) => j === i ? { ...q, ...patch } : q) });

  async function upload(file: File, kind: 'logo' | 'cover') {
    setBusy(kind); setError('');
    try {
      const path = await uploadMedia(providerId, file, kind);
      set({ [`${kind}_path`]: path });
      setMessage('Photo ajoutée. Pense à enregistrer.');
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  async function addGallery(files: File[]) {
    if (!files.length || busy || saving || state.loading) return;
    setBusy('gallery'); setError(''); setMessage(''); setRefusals([]);
    try {
      const { added, skipped } = await uploadBatch(files, draft.gallery_paths.length, async (file, i) => {
        setProgress(`${i + 1}/${files.length}`);
        const path = await uploadMedia(providerId, file, 'gallery');
        setDraft(d => d && { ...d, gallery_paths: [...d.gallery_paths, path] });
      }, (file, e) => setRefusals(list => [...list, `${file.name} — ${e instanceof Error ? e.message : 'Envoi impossible.'}`]));
      if (skipped) setRefusals(list => [...list, `Galerie complète (12/12). Fichiers non envoyés : ${skipped}.`]);
      if (added) setMessage('Galerie mise à jour. Pense à enregistrer.');
    } finally { setBusy(''); setProgress(''); }
  }
  async function save() {
    const bad = draft!.custom_questions.find(q => q.label.trim().length < 2 || (q.type === 'choice' && (q.options ?? []).length < 2));
    if (bad) { setError('Chaque question doit avoir un intitulé, et une question à choix au moins 2 réponses (séparées par des virgules).'); setTab('Réservation'); return; }
    setSaving(true); setError(''); setMessage('');
    try {
      const widgets = (draft!.widgets ?? []).map(w => ({ ...w, title: w.title?.trim() || undefined, text: w.text?.trim() || undefined }));
      const saved = await saveMyPage({ ...draft!, widgets, sections: sectionsOfWidgets(widgets), custom_questions: draft!.custom_questions.map(q => ({ id: q.id, label: q.label.trim(), type: q.type, required: q.required, ...(q.type === 'choice' ? { options: q.options } : {}) })) });
      if (Object.keys(draft.gallery_media).length && !saved.gallery_media) {
        setError('Profil enregistré, mais le serveur ne prend pas encore en charge les réglages des médias. Ils restent en brouillon.');
        return;
      }
      setMessage('Enregistré. Ton profil et ta page de réservation sont à jour.'); setRefresh(n => n + 1);
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  }

  const saveBar = <div className="blade-save-bar"><BladeButton variant="default" disabled={saving || !!busy} onClick={save}>{saving ? 'Enregistrement…' : 'Enregistrer'}</BladeButton>
    <Link className="blade-text-link" to={`/blade/profil/${providerId}`} target="_blank">Voir mon profil <ArrowRight size={16}/></Link>
    <Link className="blade-text-link" to={`/blade/client/reserver?pro=${providerId}`} target="_blank">Voir ma page de réservation <ArrowRight size={16}/></Link>
    <Status error={error} message={message}/></div>;

  return <>
    <FontSamples/>
    <Tabs options={['Profil', 'Réservation']} value={tab} onChange={setTab}/>
    {tab === 'Profil' ? <>
      <Section title="Modèle de page">
        <div className="blade-choices blade-layout-choices" role="group" aria-label="Modèle de page">
          {LAYOUT_KEYS.map(k => { const locked = !!myPlan && !layoutAllowed(k, myPlan.plan) && layoutOf(state.data?.page?.layout) !== k;
            return <button type="button" key={k} disabled={locked} className={`blade-choice ${layoutOf(draft.layout) === k ? 'active' : ''}${locked ? ' is-locked' : ''}`} aria-pressed={layoutOf(draft.layout) === k} onClick={() => set({ layout: k })}>
              <span className={`blade-layout-thumb is-${k}`} aria-hidden="true"><i/><i/><i/><i/></span>
              <strong>{LAYOUTS[k].label}</strong><small>{locked ? 'Inclus dans le plan Premium' : LAYOUTS[k].hint}</small>
            </button>; })}
        </div>
        <p className="blade-note">Ta couleur, ta police, tes photos et tes prestations restent les mêmes : seule la mise en page change.{myPlan && myPlan.plan !== 'premium' && !layoutAllowed(layoutOf(state.data?.page?.layout), myPlan.plan) && <> <strong>Ton modèle {LAYOUTS[layoutOf(state.data?.page?.layout)].label} n’est plus affiché à tes clients : ils voient le modèle Classique jusqu’à ton passage en Premium.</strong></>}{myPlan && myPlan.plan !== 'premium' && <> Les modèles Vitrine et Salon sont inclus dans le plan <Link className="blade-text-link" to="/blade/pro/abonnement?plan=premium">Premium</Link> ; tu peux les voir en aperçu.</>}</p>
        <Link className="blade-text-link" to={`/blade/profil/${providerId}?modele=${layoutOf(draft.layout)}`} target="_blank">Aperçu du modèle {LAYOUTS[layoutOf(draft.layout)].label} <ArrowRight size={16}/></Link>
      </Section>
      <div className="blade-two-columns">
        <Section title="Couleur et police">
          <div className="blade-swatches" role="group" aria-label="Couleur principale">
            {PALETTE.map(c => <button type="button" key={c} className="blade-swatch" style={{ background: c }} aria-label={`Couleur ${c}`} aria-pressed={draft.accent_color.toLowerCase() === c.toLowerCase()} onClick={() => set({ accent_color: c })}/>)}
            <label className="blade-swatch-custom">Autre<input type="color" value={draft.accent_color} onChange={e => set({ accent_color: e.target.value.toUpperCase() })}/></label>
          </div>
          <div className="blade-choices blade-choices-small" role="group" aria-label="Police">
            {FONT_KEYS.map(k => <button type="button" key={k} className={`blade-choice ${draft.font_key === k ? 'active' : ''}`} aria-pressed={draft.font_key === k} onClick={() => set({ font_key: k as FontKey })} style={{ fontFamily: FONTS[k].heading }}><strong>{FONTS[k].label}</strong><small style={{ fontFamily: FONTS[k].body }}>Aa · {name}</small></button>)}
          </div>
        </Section>
        <Section title="Aperçu">
          <BrandScope accent={draft.accent_color} font={draft.font_key}><div className="blade-preview-box">
            <div className="blade-brand-identity blade-preview-identity"><BrandLogo url={draft.logo_path ? urls[draft.logo_path] : undefined} name={name} logoStyle={draft.logo_style}/><div><h2>{name}</h2>{draft.city && <p>{draft.city}</p>}</div></div>
            <p>{draft.bio || 'Ta présentation apparaîtra ici.'}</p>
            <div className="blade-inline"><BladeButton variant="default">Réserver</BladeButton><BladeButton>Voir les prestations</BladeButton></div>
          </div></BrandScope>
        </Section>
      </div>
      <Section title="Logo et couverture">
        <div className="blade-media-row">
          <MediaPicker label="Logo" url={draft.logo_path ? urls[draft.logo_path] : undefined} busy={!!busy || saving || state.loading} onPick={f => upload(f, 'logo')} onRemove={() => set({ logo_path: null })}/>
          <MediaPicker label="Photo de couverture" url={draft.cover_path ? urls[draft.cover_path] : undefined} busy={!!busy || saving || state.loading} onPick={f => upload(f, 'cover')} onRemove={() => set({ cover_path: null })}/>
        </div>
        {draft.logo_path && urls[draft.logo_path] && <LogoTuner url={urls[draft.logo_path]} name={name} value={draft.logo_style} onChange={logo_style => set({ logo_style })}/>}
        <p className="blade-note">Photos : JPEG, PNG ou WebP, 25 Mo maximum, allégées automatiquement à l’envoi. Vidéos (galerie) : MP4, WebM ou MOV, 20 Mo maximum.</p>
      </Section>
      <Section title="Présentation">
        <div className="blade-fields">
          <div className="blade-field-full"><Field label="Présentation (bio)" type="textarea" value={draft.bio ?? ''} onChange={v => set({ bio: v })}/></div>
          <CityField value={draft.city ?? ''} onChange={v => set({ city: v })}/>
          {showSalon && <Field label="Adresse du salon (sur place)" value={draft.salon_address ?? ''} onChange={v => set({ salon_address: v })}/>}
          {showSalon && state.data?.page && 'salon_address_visible' in state.data.page && <div className="blade-field-full">
            <label className="blade-checkbox"><input type="checkbox" checked={draft.salon_address_visible} onChange={e => set({ salon_address_visible: e.target.checked })}/>Afficher mon adresse sur mon profil</label>
            <p className="blade-note">Masquée, elle n'est donnée au client qu'après sa réservation. L'annuaire des salons garde sa propre adresse.</p>
          </div>}
          <Field label="Instagram (sans @)" value={draft.instagram ?? ''} onChange={v => set({ instagram: v })}/>
          <Field label="TikTok (sans @)" value={draft.tiktok ?? ''} onChange={v => set({ tiktok: v })}/>
        </div>
      </Section>
      <Section title="Mon profil, bloc par bloc">
        <p className="blade-note">Glisse les blocs pour les réordonner, passe-les en demi-largeur pour les mettre côte à côte, renomme-les ou ajoute un texte libre. L’aperçu se met à jour en direct.</p>
        <div className="blade-wlayout">
          <WidgetBoard value={draft.widgets ?? []} onChange={widgets => set({ widgets })}/>
          <div className="blade-wpreview" aria-label="Aperçu en direct du profil"><span className="blade-wpreview-tag">Aperçu en direct</span>
            <ProviderProfileView preview data={{ ...state.data, page: draft }}/></div>
        </div>
      </Section>
      <Section title={`Galerie (${draft.gallery_paths.length}/12)`} action={<BladeButton disabled={draft.gallery_paths.length >= MAX_MEDIA || !!busy || saving || state.loading} onClick={() => galleryRef.current?.click()}><Plus size={16}/>Ajouter</BladeButton>}>
        <input ref={galleryRef} type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime" hidden onChange={e => {
          void addGallery(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}/>
        {progress && <p role="status">Envoi en cours · {progress}</p>}
        {refusals.length > 0 && <ul role="alert" className="blade-media-errors">{refusals.map((reason, i) => <li key={i}>{reason}</li>)}</ul>}
        {draft.gallery_paths.some(isVideoPath) && <p className="blade-note">Choisis un passage de 60 s maximum par vidéo. Le fichier original reste intact.</p>}
        {draft.gallery_paths.length ? <div className="blade-gallery-grid">{draft.gallery_paths.map((p, i) => <figure key={p}>
          {urls[p] ? <GalleryMedia path={p} url={urls[p]} label={`${isVideoPath(p) ? 'Vidéo' : 'Photo'} ${i + 1}`}
            settings={draft.gallery_media[p]} edit={value => set({ gallery_media: { ...draft.gallery_media, [p]: value } })}/>
            : <div className="blade-media-empty">…</div>}
          <BladeButton disabled={!!busy || saving} onClick={() => {
            const paths = draft.gallery_paths.filter(x => x !== p);
            set({ gallery_paths: paths, gallery_media: gallerySettings(paths, draft.gallery_media) });
          }}>Retirer</BladeButton>
        </figure>)}</div>
          : <EmptyState icon="image" title="Aucun média" description="Ajoute tes réalisations en photo ou en vidéo (uniquement avec l’accord de tes clients)." compact/>}
      </Section>
    </> : <>
      <Section title="Lieux proposés">
        <div className="blade-choices">{MODE_CHOICES.map(([v, l, d]) => <button type="button" key={v} className={`blade-choice ${draft.booking_modes === v ? 'active' : ''}`} aria-pressed={draft.booking_modes === v} onClick={() => set({ booking_modes: v })}><strong>{l}</strong><small>{d}</small></button>)}</div>
      </Section>
      <Section title="Ordre des étapes">
        <div className="blade-choices">{ORDER_CHOICES.map(o => <button type="button" key={o} className={`blade-choice ${draft.step_order === o ? 'active' : ''}`} aria-pressed={draft.step_order === o} onClick={() => set({ step_order: o })}><strong>{stepsFor(o, draft.booking_modes).filter(s => s !== 'recap').map(s => STEP_NAMES[s]).join(' → ')}</strong></button>)}</div>
      </Section>
      <Section title="Message et conditions">
        <div className="blade-fields">
          <div className="blade-field-full"><Field label="Message d’accueil (affiché en haut de la réservation)" type="textarea" value={draft.welcome_message ?? ''} onChange={v => set({ welcome_message: v })}/></div>
          <div className="blade-field-full"><Field label="Conditions (annulation, retard, consignes…)" type="textarea" value={draft.booking_rules ?? ''} onChange={v => set({ booking_rules: v })}/></div>
        </div>
        <p className="blade-note">Si tu écris des conditions, le client doit les accepter avant de réserver.</p>
      </Section>
      <Section title={`Questions au client (${draft.custom_questions.length}/5)`} action={<BladeButton disabled={draft.custom_questions.length >= 5} onClick={() => set({ custom_questions: [...draft.custom_questions, { id: shortId('q'), label: '', type: 'text', required: false }] })}><Plus size={16}/>Ajouter une question</BladeButton>}>
        {!draft.custom_questions.length && <EmptyState icon="message" title="Aucune question" description="Ex. : type de cheveux, longueur souhaitée, allergies…" compact/>}
        {draft.custom_questions.map((q, i) => <div key={q.id} className="blade-question-row">
          <div className="blade-fields">
            <div className="blade-field-full"><Field label={`Question ${i + 1}`} value={q.label} onChange={v => setQ(i, { label: v })}/></div>
            <label className="blade-field"><span>Type de réponse</span><select value={q.type} onChange={e => setQ(i, { type: e.target.value as Question['type'] })}>{QUESTION_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            {q.type === 'choice' && <ChoiceOptions value={q.options ?? []} onChange={options => setQ(i, { options })}/>}
          </div>
          <div className="blade-inline"><label className="blade-checkbox"><input type="checkbox" checked={q.required} onChange={e => setQ(i, { required: e.target.checked })}/>Réponse obligatoire</label>
            <BladeButton disabled={i === 0} onClick={() => set({ custom_questions: moveItem(draft.custom_questions, i, -1) })}>↑</BladeButton>
            <BladeButton onClick={() => set({ custom_questions: draft.custom_questions.filter(x => x.id !== q.id) })}>Supprimer</BladeButton></div>
        </div>)}
      </Section>
    </>}
    {saveBar}
  </>;
}

function ChoiceOptions({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  return <Field label="Réponses proposées (séparées par des virgules)" value={text} onChange={v => { setText(v); onChange(parseOptions(v)); }}/>;
}
