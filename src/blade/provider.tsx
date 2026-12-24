import { DurationInput } from './duration-input';
import { splitDuration, totalMinutes } from './duration';
import { parsePrice, priceText } from './price-label';
import { useEffect, useState, type ReactNode } from 'react';
import { PlanBanner, PlanGate } from './plan';
import { PendingProvidersBanner } from './superadmin';
import { DEFAULT_PRICING } from '../../supabase/functions/_shared/blade-booking-rules';
import { durationLabel } from './booking-place';
import { fixedMode, travels } from './model';
import { ProTrips } from './trip';
import { Link } from 'react-router-dom';
import { useProData, PageHeading, Section, EmptyState, BladeButton, Modal, Tabs, Icon } from './common';
import { mediaEmails, useSession, useProviderVehicle, saveProviderRecord, saveVehicleReading, saveVehicleMaintenance, sendProviderEmail, fmtPrice, fmtDate, isoDate, type ProviderBundle, type ProviderService, type ProviderTemplate, type ProviderClient } from './data';
import { revenueByMonth, cityVisits, positiveInterval, serviceSchema, clientStats, CLIENT_TIERS, CLIENT_TIER_ORDER, type ClientTier } from './provider-model';
import { computeDue } from '@/lib/vehicle';
import { ProviderCityMap } from './provider-map';
import { BladeVehicle3D } from './vehicle3d';
import { Publications } from './publications';
import { saveServiceCategory, deleteServiceCategory, reorderServiceCategories } from './data';
import { cleanCategoryName, durationPatch, groupsForEditor, moveItem, servicesCount, usesOnSite, CATEGORY_LIMIT, CATEGORY_NAME_MAX, type ServiceCategory } from './service-categories-model';

export function Field({ label, value, onChange, type='text', required=false }: {label:string;value:string;onChange:(v:string)=>void;type?:string;required?:boolean}) {
  return <label className="blade-field"><span>{label}</span>{type==='textarea'?<textarea value={value} onChange={e=>onChange(e.target.value)} required={required}/>:<input type={type} value={value} onChange={e=>onChange(e.target.value)} min={type==='number'?0:undefined} step={type==='number'?'any':undefined} required={required}/>}</label>;
}
export function Status({ error, message }: {error?:string|null;message?:string}) { return error?<p className="blade-form-error" role="alert">{error}</p>:message?<p className="blade-note" role="status">{message}</p>:null; }
export function ProviderPage({ title, children }: {title:string;children:(data:ProviderBundle,reload:()=>void)=>ReactNode}) {
  const { state, reload } = useProData();
  return <><PageHeading pro title={title}/>{!state.ready||(state.loading&&!state.data)?<p role="status">Chargement…</p>:!state.signedIn?<EmptyState title="Connexion requise" icon="user" action={<BladeButton asChild><Link to="/blade/connexion?espace=pro">Se connecter</Link></BladeButton>}/>:!state.isAdmin?<EmptyState title="Espace professionnel réservé" icon="user"/>:<>{state.error && <><Status error={state.error}/><BladeButton onClick={reload}>Réessayer</BladeButton></>}{state.data && children(state.data,reload)}</>}</>;
}
export function ProviderDashboard() { return <ProviderPage title="Dashboard">{data=><><PendingProvidersBanner/><PlanBanner/><DashboardBody data={data}/></>}</ProviderPage>; }
function DashboardBody({data}:{data:ProviderBundle}) {
  const showTravel = travels(useProData().modes);
  const [year,setYear]=useState(new Date().getFullYear());const [from,setFrom]=useState(`${year}-01-01`);const [to,setTo]=useState(`${year}-12-31`);
  const revenue=revenueByMonth(data.bookings,data.work,year); const visits=showTravel ? cityVisits(data.bookings,from,to,isoDate(new Date())) : [];
  const years=[...new Set([new Date().getFullYear(),...data.bookings.map(b=>Number(b.appointment_date.slice(0,4))),...data.work.map(w=>Number(w.prestation_date.slice(0,4)))])].sort((a,b)=>b-a);
  const max=Math.max(1,...revenue.months.map(m=>m.revenue));
  return <>{showTravel && <ProTrips data={data}/>}
    <div className="blade-provider-dashboard">
    {showTravel && <Section title="Villes fréquentées"><div className="blade-fields"><Field label="Du" value={from} onChange={setFrom} type="date"/><Field label="Au" value={to} onChange={setTo} type="date"/></div><ProviderCityMap cities={visits}/>{visits.length?<ol className="blade-provider-ranking">{visits.map(v=><li key={v.city}><span>{v.city}</span><strong>{v.count} visites</strong>{v.proxy>0&&<small>{v.proxy} confirmées passées (approximation historique)</small>}</li>)}</ol>:<EmptyState compact title="Aucune visite localisée pour cette période" icon="pin"/>}</Section>}
    <Section title="Chiffre d’affaires mensuel"><label className="blade-field"><span>Année</span><select value={year} onChange={e=>setYear(Number(e.target.value))}>{years.map(y=><option key={y}>{y}</option>)}</select></label><p className="blade-provider-total">{fmtPrice(revenue.total)} <small>Total {year}</small></p><p className="blade-note">CA des réservations confirmées et prestations réalisées. Ce montant n’est pas un relevé d’encaissements.</p><div className="blade-provider-chart" aria-label="Chiffre d’affaires par mois">{revenue.months.map(m=><div key={m.month}><div className="blade-provider-track"><span style={{height:`${100*m.revenue/max}%`}} title={`${m.month} : ${fmtPrice(m.revenue)}`}/></div><small>{m.month}</small></div>)}</div><dl className="blade-provider-months">{revenue.months.map(m=><div key={m.month}><dt>{m.month}</dt><dd>{fmtPrice(m.revenue)}</dd></div>)}</dl></Section></div></>;
}
export function ProviderPrices() { return <ProviderPage title="Prix">{(data,reload)=><PriceBody data={data} reload={reload}/>}</ProviderPage>; }
const ruleLabels:Record<string,string>={travel_free_minutes:'Minutes gratuites',travel_interval_minutes:'Durée d’une tranche (minutes)',travel_fee_per_interval:'Prix par tranche (€)',early_hour_threshold:'Seuil du matin (heure)',early_hour_fee:'Supplément matin (€)',late_hour_threshold:'Seuil du soir (heure)',late_hour_fee:'Supplément soir (€)',same_day_fee:'Supplément le jour même (€)',sunday_fee:'Supplément dimanche (€)'};
function PriceBody({data,reload}:{data:ProviderBundle;reload:()=>void}) {
  const { modes } = useProData();
  const travel = data.pricing.filter(r => r.setting_key.startsWith('travel_'));
  // Matin/soir s'appliquent aussi sur place ; jour même et dimanche seulement en déplacement.
  const extras = data.pricing.filter(r => !r.setting_key.startsWith('travel_') && (travels(modes) || !['same_day_fee', 'sunday_fee'].includes(r.setting_key)));
  // blade_save_record ne peut modifier qu'une règle déjà rattachée au pro.
  const defaults = Object.entries(DEFAULT_PRICING).filter(([key]) => key.startsWith('travel_') && !travel.some(r => r.setting_key === key));
  const rule = (r: ProviderBundle['pricing'][number]) => <PriceRow key={r.id} label={ruleLabels[r.setting_key] || r.setting_key}
    value={r.setting_value} interval={r.setting_key === 'travel_interval_minutes'} hour={r.setting_key.endsWith('_threshold')}
    save={v => saveProviderRecord(data.provider_id, 'pricing', r.id, { setting_value: v }).then(reload)}/>;
  return <>
    <Section title="Prix des services">
      {data.services.map(s => <PriceRow key={s.id} label={s.name} value={s.price} serviceLabel={s.price_label ?? null} save={(price, price_label) => saveProviderRecord(data.provider_id, 'price', s.id, { price, price_label }).then(reload)}/>)}
      {!data.services.length && <EmptyState compact title="Aucune prestation"/>}
    </Section>
    {travels(modes) && <>
      <Section title="Frais de déplacement">
        {travel.map(rule)}
        {defaults.length > 0 && <>
          <p className="blade-note">Ces tarifs par défaut s’appliquent en attendant que les règles correspondantes soient rattachées à ton compte. Tu ne peux pas encore les modifier.</p>
          <dl className="blade-key-values">{defaults.map(([key, value]) => <div key={key}><dt>{ruleLabels[key]}</dt><dd>{value}</dd></div>)}</dl>
        </>}
      </Section>
    </>}
    {extras.length > 0 && <Section title="Suppléments horaires">{extras.map(rule)}</Section>}
  </>;
}
function ServicePriceField({label,value,onChange}:{label:string;value:string;onChange:(v:string)=>void}) {
  const parsed = parsePrice(value);
  return <div><Field label={label} type="text" value={value} onChange={onChange} required/>
    <small>Un montant ou un texte, par exemple « À partir de 30 € »</small>
    <div aria-live="polite">{parsed?.price_label && <small>{/\d/.test(parsed.price_label)
      ? `Montant utilisé pour le total et l'acompte : ${fmtPrice(parsed.price)}`
      : 'Sans montant, la réservation affichera ton texte et 0 € sera compté.'}</small>}</div>
  </div>;
}
const invalidPrice = 'Indique un prix de 0 à 10 000 € ou un texte de 60 caractères maximum.';
function PriceRow({label,value,serviceLabel,save,interval=false,hour=false}:{label:string;value:number;serviceLabel?:string|null;save:(v:number,priceLabel?:string|null)=>Promise<void>;interval?:boolean;hour?:boolean}) {
  const initial=serviceLabel??String(value);
  const [draft,setDraft]=useState(initial);const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');useEffect(()=>setDraft(initial),[initial]);
  const submit=async()=>{
    const parsed=serviceLabel===undefined?undefined:parsePrice(draft);
    if(parsed===null){setError(invalidPrice);return;}
    const n=parsed?.price??Number(draft);if(!draft.trim()||!Number.isFinite(n)||n<0||(interval&&!positiveInterval.safeParse(n).success)||(hour&&(n>24||!Number.isInteger(n)))){setError('Renseignez une valeur valide ; une tranche doit être strictement positive et un seuil entre 0 et 24.');return;}setBusy(true);setError('');try{await save(n,parsed?.price_label);setMessage('Enregistré.');}catch(e){setError(e instanceof Error?e.message:'Enregistrement impossible.');}finally{setBusy(false);}};
  return <div className="blade-provider-price">{serviceLabel===undefined?<Field label={label} value={draft} onChange={setDraft} type="number"/>:<ServicePriceField label={label} value={draft} onChange={setDraft}/>}<BladeButton onClick={submit} disabled={busy||draft===initial} aria-label={`Enregistrer ${label}`}><Icon name="coins"/>Enregistrer</BladeButton><Status error={error} message={message}/></div>;
}
export function ProviderServices() {return <ProviderPage title="Prestations">{(data,reload)=><><ServicesBody data={data} reload={reload}/><Publications data={data}/></>}</ProviderPage>;}
function ServicesBody({data,reload}:{data:ProviderBundle;reload:()=>void}) {
  const fixed = fixedMode(useProData().modes);
  const [tab,setTab]=useState('Services proposés');const [edit,setEdit]=useState<ProviderService|null|undefined>(undefined);const [work,setWork]=useState(false);const [cats,setCats]=useState(false);const [into,setInto]=useState('');const [copied,setCopied]=useState('');
  const addTo=(id:string)=>{setInto(id);setEdit(null);};
  const copyLink=async(id:string,name:string)=>{const url=`${window.location.origin}/blade/profil/${data.provider_id}?categorie=${id}`;try{await navigator.clipboard.writeText(url);setCopied(`Lien de « ${name} » copié.`);}catch{setCopied(`Lien de « ${name} » : ${url}`);}};
  return <><div className="blade-toolbar"><Tabs options={['Services proposés','Prestations réalisées']} value={tab} onChange={setTab}/><span className="blade-toolbar-actions">{tab==='Services proposés'&&<BladeButton onClick={()=>setCats(true)}>Catégories</BladeButton>}<BladeButton variant="default" onClick={()=>tab==='Services proposés'?addTo(''):setWork(true)}><Icon name="scissors"/>Ajouter une prestation</BladeButton></span></div>{tab==='Services proposés'&&<p className="blade-note">Change la durée directement dans la liste. Les rendez-vous déjà pris gardent la leur. Range tes prestations par catégorie : tes clients les voient dans le même ordre, sur ton profil et en réservant.</p>}<Status message={copied}/>{tab==='Services proposés'?<div className="blade-provider-list">{groupsForEditor(data.services,data.categories).map(g=><div key={g.id??'autres'} className="blade-svc-admin-group">{g.name&&<h2 className="blade-svc-admin-title">{g.name}<small>{servicesCount(g.services.length)}</small>{g.id&&<span className="blade-svc-admin-actions"><button type="button" className="blade-text-link" onClick={()=>addTo(g.id!)}>Ajouter une prestation</button>{g.services.some(s=>s.is_active)&&<button type="button" className="blade-text-link" onClick={()=>void copyLink(g.id!,g.name!)}>Copier le lien</button>}</span>}</h2>}{!g.services.length&&<p className="blade-note">Vide : cette catégorie n’apparaît pas encore à tes clients.</p>}{g.services.map(s=><article key={s.id}><div><h3>{s.name}</h3><p>{s.description}</p><small>{durationLabel(s, fixed)} · {s.is_active?'Active':'Archivée'}</small><DurationEditor key={`${s.duration_minutes}-${s.duration_domicile_minutes}`} data={data} service={s} fixed={fixed} reload={reload}/></div><strong>{priceText(s)}</strong><BladeButton onClick={()=>setEdit(s)}>Modifier</BladeButton></article>)}</div>)}</div>:<div className="blade-provider-list">{data.work.map(w=><article key={w.id}><div><h3>{w.name}</h3><p>{fmtDate(w.prestation_date)} · {w.client_name||'Client non renseigné'}</p><small>{w.booking_id?'Liée à un rendez-vous — sans double comptage':w.notes}</small></div><strong>{fmtPrice(w.amount)}</strong></article>)}{!data.work.length&&<EmptyState compact title="Aucune prestation réalisée enregistrée" icon="scissors"/>}</div>}{edit!==undefined&&<Modal title={edit?'Modifier la prestation':'Nouvelle prestation'} onClose={()=>setEdit(undefined)}><ServiceEditor data={data} service={edit} into={into} reload={reload} done={()=>{setEdit(undefined);reload();}}/></Modal>}{cats&&<Modal title="Catégories de prestations" onClose={()=>{setCats(false);reload();}}><CategoryManager categories={data.categories??[]} services={data.services} changed={reload}/></Modal>}{work&&<Modal title="Prestation réalisée" onClose={()=>setWork(false)}><WorkEditor data={data} done={()=>{setWork(false);reload();}}/></Modal>}</>;
}
function durationError(specific: boolean, fixed: boolean) {
  if (specific) return 'Indique une durée entre 5 min et 10 h.';
  return 'Indique une durée entre 1 min et 24 h.' + (fixed ? '' : ' Sur place, laisse vide ou indique une durée entre 5 min et 10 h.');
}

/** Durée modifiable sans ouvrir la fiche. */
function DurationEditor({data,service,fixed,reload}:{data:ProviderBundle;service:ProviderService;fixed:ReturnType<typeof fixedMode>;reload:()=>void}) {
  const first=String(usesOnSite(service,fixed)?service.duration_domicile_minutes:service.duration_minutes);
  const second=String(service.duration_domicile_minutes??'');
  const [mainFields,setMain]=useState(splitDuration(Number(first)));
  const [siteFields,setOnSite]=useState(splitDuration(service.duration_domicile_minutes));
  const main=totalMinutes(mainFields), onSite=totalMinutes(siteFields);
  const [busy,setBusy]=useState(false);const [error,setError]=useState('');
  const changed=main!==first||(!fixed&&onSite!==second);
  const save=async()=>{
    const patch=main===null||onSite===null ? null : durationPatch(service,fixed,main,onSite);
    if(!patch){setError(durationError(usesOnSite(service,fixed),!!fixed));return;}
    setBusy(true);setError('');
    // Le serveur conserve la catégorie et le libellé de prix si le montant reste identique.
    const {name,description,price,is_active}=service;
    try{await saveProviderRecord(data.provider_id,'service',service.id,{name,description,price,is_active,...patch});reload();}
    catch(e){setError(e instanceof Error?e.message:'Enregistrement impossible.');}finally{setBusy(false);}
  };
  return <form className="blade-duration" onSubmit={e=>{e.preventDefault();void save();}}>
    <DurationInput label={fixed?'Durée':'À domicile'} serviceName={service.name} value={mainFields} onChange={setMain}/>
    {!fixed&&<DurationInput label="Sur place" serviceName={service.name} value={siteFields} onChange={setOnSite} optional/>}
    {changed&&<BladeButton type="submit" variant="default" disabled={busy}>{busy?'Enregistrement…':'Enregistrer'}</BladeButton>}
    <Status error={error}/>
  </form>;
}
const NEW_CATEGORY='__new__';
function ServiceEditor({data,service,into,reload,done}:{data:ProviderBundle;service:ProviderService|null;into:string;reload:()=>void;done:()=>void}) {
  const fixed = fixedMode(useProData().modes);
  const [siteFields,setOnSite]=useState(splitDuration(service?.duration_domicile_minutes));
  // Une durée spécifique peut subsister après le passage au seul mode sur place.
  const onlyOnSite = fixed === 'domicile' && service?.duration_domicile_minutes != null;
  const [name,setName]=useState(service?.name||'');const [description,setDescription]=useState(service?.description||'');const [price,setPrice]=useState(service?service.price_label??String(service.price):'');
  const [fields,setDuration]=useState(onlyOnSite ? siteFields : splitDuration(service?.duration_minutes));
  const [active,setActive]=useState(service?.is_active??true);const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [added,setAdded]=useState<ServiceCategory[]>([]);const categories=[...(data.categories??[]),...added.filter(a=>!data.categories?.some(c=>c.id===a.id))];const wantedCategory=service?service.category_id:into;const [category,setCategory]=useState(wantedCategory&&categories.some(c=>c.id===wantedCategory)?wantedCategory:'');const [newCategory,setNewCategory]=useState('');
  return <form className="blade-local-form" onSubmit={async e=>{e.preventDefault();const tariff=parsePrice(price);
    if(!tariff){setError(invalidPrice);return;}
    const duration=totalMinutes(fields), onSite=totalMinutes(siteFields);
    if(!duration||onSite===null){setError(durationError(onlyOnSite,!!fixed));return;}
    const parsed=serviceSchema.safeParse({name,description,price:tariff.price,
    duration_minutes:onlyOnSite ? service.duration_minutes : duration,
    duration_domicile_minutes:onlyOnSite ? duration : fixed ? undefined : onSite,
    is_active:active});if(!parsed.success){setError('Vérifie le nom et le prix. '+durationError(onlyOnSite,!!fixed));return;}setBusy(true);setError('');try{
      let chosen=category;
      if(category===NEW_CATEGORY){const n=cleanCategoryName(newCategory);if(!n){setError(`Donne à la catégorie un nom de 1 à ${CATEGORY_NAME_MAX} caractères.`);return;}
        // Gardée si la prestation échoue ensuite : un nouvel essai ne la crée pas deux fois.
        chosen=await saveServiceCategory(null,n);setAdded(l=>[...l,{id:chosen,name:n}]);setCategory(chosen);reload();}
      await saveProviderRecord(data.provider_id,'service',service?.id||null,{...parsed.data,price_label:tariff.price_label,...(categories.length||chosen?{category_id:chosen||null}:{})});done();}catch(e){setError(e instanceof Error?e.message:'Erreur');}finally{setBusy(false);}}}><div className="blade-fields"><Field label="Nom" value={name} onChange={setName} required/>
    <DurationInput label={fixed ? "Durée" : "Durée à domicile"} value={fields} onChange={setDuration}/>
    {!fixed && <DurationInput label="Durée sur place" value={siteFields} onChange={setOnSite} optional/>}
    <ServicePriceField label="Prix" value={price} onChange={setPrice}/><Field label="Description" type="textarea" value={description} onChange={setDescription}/><label className="blade-field"><span>Catégorie</span><select value={category} onChange={e=>setCategory(e.target.value)}><option value="">Sans catégorie</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}{categories.length<CATEGORY_LIMIT&&<option value={NEW_CATEGORY}>Nouvelle catégorie…</option>}</select></label>{category===NEW_CATEGORY&&<Field label="Nom de la nouvelle catégorie" value={newCategory} onChange={setNewCategory} required/>}</div><label className="blade-checkbox"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/>Service actif (désactiver pour archiver)</label><Status error={error}/><BladeButton type="submit" variant="default" disabled={busy}>Enregistrer</BladeButton></form>;
}
function CategoryManager({categories,services,changed}:{categories:ServiceCategory[];services:ProviderService[];changed:()=>void}) {
  const [list,setList]=useState(categories);const [name,setName]=useState('');const [editing,setEditing]=useState<string|null>(null);const [draft,setDraft]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');try{await fn();changed();}catch(e){setError(e instanceof Error?e.message:'Erreur');}finally{setBusy(false);}};
  const count=(id:string)=>services.filter(s=>s.category_id===id).length;
  const add=()=>{const n=cleanCategoryName(name);if(!n){setError(`Donne un nom de 1 à ${CATEGORY_NAME_MAX} caractères.`);return;}void run(async()=>{const id=await saveServiceCategory(null,n);setList(l=>[...l,{id,name:n}]);setName('');});};
  const rename=(c:ServiceCategory)=>{const n=cleanCategoryName(draft);if(!n){setError(`Donne un nom de 1 à ${CATEGORY_NAME_MAX} caractères.`);return;}void run(async()=>{await saveServiceCategory(c.id,n);setList(l=>l.map(x=>x.id===c.id?{...x,name:n}:x));setEditing(null);});};
  const remove=(c:ServiceCategory)=>{const n=count(c.id);if(!window.confirm(n?`Supprimer « ${c.name} » ? Ses ${servicesCount(n)} restent en ligne, sans catégorie.`:`Supprimer « ${c.name} » ?`))return;void run(async()=>{await deleteServiceCategory(c.id);setList(l=>l.filter(x=>x.id!==c.id));});};
  const move=(i:number,d:number)=>{const next=moveItem(list,i,d);if(next===list)return;void run(async()=>{await reorderServiceCategories(next.map(c=>c.id));setList(next);});};
  return <div className="blade-local-form blade-cat-manager">
    <p className="blade-note">Tes catégories regroupent tes prestations sur ta page publique, dans cet ordre. Une catégorie sans prestation active n’apparaît pas aux clients. Les noms sont publics : n’y mets aucune donnée personnelle.</p>
    {list.length?<ol className="blade-cat-list">{list.map((c,i)=><li key={c.id}>{editing===c.id?<form onSubmit={e=>{e.preventDefault();rename(c);}}><input aria-label="Nouveau nom" value={draft} maxLength={CATEGORY_NAME_MAX} onChange={e=>setDraft(e.target.value)} autoFocus/><BladeButton type="submit" variant="default" disabled={busy}>OK</BladeButton><BladeButton type="button" onClick={()=>setEditing(null)}>Annuler</BladeButton></form>:<><span><strong>{c.name}</strong><small>{servicesCount(count(c.id))}</small></span><span className="blade-cat-actions"><BladeButton type="button" aria-label={`Monter ${c.name}`} disabled={busy||i===0} onClick={()=>move(i,-1)}>↑</BladeButton><BladeButton type="button" aria-label={`Descendre ${c.name}`} disabled={busy||i===list.length-1} onClick={()=>move(i,1)}>↓</BladeButton><BladeButton type="button" disabled={busy} onClick={()=>{setEditing(c.id);setDraft(c.name);}}>Renommer</BladeButton><BladeButton type="button" disabled={busy} onClick={()=>remove(c)}>Supprimer</BladeButton></span></>}</li>)}</ol>:<EmptyState compact title="Aucune catégorie pour l’instant" icon="scissors"/>}
    {list.length<CATEGORY_LIMIT?<form className="blade-cat-add" onSubmit={e=>{e.preventDefault();add();}}><Field label="Nouvelle catégorie" value={name} onChange={setName}/><BladeButton type="submit" variant="default" disabled={busy||!name.trim()}>Ajouter</BladeButton></form>:<p className="blade-note">Limite de {CATEGORY_LIMIT} catégories atteinte.</p>}
    <Status error={error}/>
  </div>;
}
function WorkEditor({data,done}:{data:ProviderBundle;done:()=>void}) {
  const [name,setName]=useState('');const [date,setDate]=useState('');const [amount,setAmount]=useState('');const [client,setClient]=useState('');const [booking,setBooking]=useState('');const [notes,setNotes]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  return <form className="blade-local-form" onSubmit={async e=>{e.preventDefault();if(name.trim().length<2||!amount||!Number.isFinite(Number(amount))||Number(amount)<0||!date)return;setBusy(true);try{await saveProviderRecord(data.provider_id,'work',null,{name,prestation_date:date,amount:Number(amount),client_id:client||null,booking_id:booking||null,notes});done();}catch(e){setError(e instanceof Error?e.message:'Erreur');}finally{setBusy(false);}}}><div className="blade-fields"><Field label="Intitulé" value={name} onChange={setName} required/><Field label="Date" type="date" value={date} onChange={setDate} required/><Field label="Montant (€)" type="number" value={amount} onChange={setAmount} required/><label className="blade-field"><span>Client (facultatif)</span><select value={client} onChange={e=>{setClient(e.target.value);setBooking('');}}><option value="">Non renseigné</option>{data.clients.map(c=><option key={c.id} value={c.id}>{c.name} · {c.email}</option>)}</select></label><label className="blade-field"><span>Rendez-vous d’origine (facultatif)</span><select value={booking} onChange={e=>setBooking(e.target.value)}><option value="">Aucun</option>{data.bookings.filter(b=>!client||b.client_id===client).map(b=><option key={b.id} value={b.id}>{fmtDate(b.appointment_date)} · {b.client_name}</option>)}</select></label><Field label="Notes" type="textarea" value={notes} onChange={setNotes}/></div><Status error={error}/><BladeButton type="submit" variant="default" disabled={busy}>Enregistrer</BladeButton></form>;
}
export function ProviderClients() {return <ProviderPage title="Clients">{(data,reload)=><ClientsBody data={data} reload={reload}/>}</ProviderPage>;}
function ClientsBody({data,reload}:{data:ProviderBundle;reload:()=>void}) {
  const [q,setQ]=useState('');const [id,setId]=useState('');const client=data.clients.find(c=>c.id===id);
  const [tier,setTier]=useState<ClientTier|''>('');
  // Régularité et panier moyen de chaque client, calculés sur ses rendez-vous honorés.
  const today=isoDate(new Date());const stats=new Map(data.clients.map(c=>[c.id,clientStats(c,data.bookings,today)]));
  const counts=CLIENT_TIER_ORDER.map(k=>[k,data.clients.filter(c=>stats.get(c.id)?.tier===k).length] as const);
  const visits=[...stats.values()].reduce((s,x)=>s+x.visits,0);const spent=[...stats.values()].reduce((s,x)=>s+x.spent,0);
  const total=data.clients.length;const shown=data.clients.filter(c=>(!tier||stats.get(c.id)?.tier===tier)&&`${c.name} ${c.email} ${c.phone||''}`.toLowerCase().includes(q.toLowerCase()));
  return <><p className="blade-client-total" role="status"><strong>{total}</strong> client{total>1?'s':''} au total{visits?<> · panier moyen <strong className="is-small">{fmtPrice(Math.round(spent/visits*100)/100)}</strong></>:null}{q.trim()||tier?` · ${shown.length} affiché${shown.length>1?'s':''}`:''}</p>
    <div className="blade-tier-filters" role="group" aria-label="Filtrer par régularité">{counts.map(([k,n])=><button type="button" key={k} className={`blade-tier-chip${tier===k?' active':''}`} aria-pressed={tier===k} title={CLIENT_TIERS[k].hint} onClick={()=>setTier(tier===k?'':k)}><i className={`blade-tier-dot is-${k}`} aria-hidden="true"/>{CLIENT_TIERS[k].label}<small>{n}</small></button>)}</div>
    <Field label="Rechercher par nom, email ou téléphone" value={q} onChange={setQ} type="search"/><div className="blade-provider-list">{shown.map(c=>{const s=stats.get(c.id)!;return <article key={c.id}><div><h3><i className={`blade-tier-dot is-${s.tier}`} aria-hidden="true"/>{c.name} <span className={`blade-tier-tag is-${s.tier}`} title={CLIENT_TIERS[s.tier].hint}>{CLIENT_TIERS[s.tier].label}</span></h3><p>{c.email} · {c.phone||'Téléphone non renseigné'}</p><p className="blade-client-stats">{s.visits?<>{s.visits} visite{s.visits>1?'s':''} · panier moyen {fmtPrice(s.avgBasket??0)} · dernière visite le {fmtDate(s.lastVisit!)}</>:'Aucun rendez-vous honoré'}</p><small>{c.is_blacklisted?'Bloqué · ':''}{c.unpaid_amount?`${fmtPrice(c.unpaid_amount)} impayés`:''}</small></div><BladeButton onClick={()=>setId(c.id)}>Voir la fiche</BladeButton></article>;})}</div>{client&&<Modal title={client.name} onClose={()=>setId('')}><ClientEditor key={client.id} data={data} client={client} reload={reload}/></Modal>}</>;
}
function ClientEditor({data,client,reload}:{data:ProviderBundle;client:ProviderClient;reload:()=>void}) {
  const [name,setName]=useState(client.name);const [phone,setPhone]=useState(client.phone||'');const [address,setAddress]=useState(client.address||'');const [unpaid,setUnpaid]=useState(String(client.unpaid_amount));const [blocked,setBlocked]=useState(client.is_blacklisted);const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
  const aliases=data.merges.filter(m=>m.target_email.toLowerCase()===client.email.toLowerCase());const bookings=data.bookings.filter(b=>b.client_id===client.id||(!b.client_id&&((b.client_email===client.email&&b.client_name===client.name)||aliases.some(m=>m.merged_email===b.client_email&&m.original_client_name===b.client_name))));
  return <><p>{client.email}</p><form className="blade-local-form" onSubmit={async e=>{e.preventDefault();if(!unpaid||!Number.isFinite(Number(unpaid))||Number(unpaid)<0)return;setBusy(true);try{await saveProviderRecord(data.provider_id,'client',client.id,{name,phone,address,unpaid_amount:Number(unpaid),is_blacklisted:blocked});reload();setMessage('Fiche enregistrée.');}catch(e){setError(e instanceof Error?e.message:'Erreur');}finally{setBusy(false);}}}><div className="blade-fields"><Field label="Nom" value={name} onChange={setName} required/><Field label="Téléphone" type="tel" value={phone} onChange={setPhone}/><Field label="Adresse" value={address} onChange={setAddress}/><Field label="Impayés (€)" type="number" value={unpaid} onChange={setUnpaid}/></div><label className="blade-checkbox"><input type="checkbox" checked={blocked} onChange={e=>setBlocked(e.target.checked)}/>Client bloqué</label><Status error={error} message={message}/><BladeButton type="submit" disabled={busy}>Enregistrer</BladeButton></form><Section title="Historique des rendez-vous"><div className="blade-provider-list">{bookings.map(b=><article key={b.id}><div><h3>{fmtDate(b.appointment_date)} · {b.appointment_time.slice(0,5)}</h3><p>{b.services?.name} · {b.status}</p><small>{b.client_address}</small></div><strong>{fmtPrice(b.total_price)}</strong></article>)}</div>{!bookings.length&&<EmptyState compact title="Aucun rendez-vous"/>}</Section><Section title="Prestations réalisées">{data.work.filter(w=>w.client_id===client.id).map(w=><p key={w.id}>{fmtDate(w.prestation_date)} · {w.name} · {fmtPrice(w.amount)}</p>)}</Section>{aliases.length>0&&<Section title="Fusions existantes">{aliases.map(a=><p key={`${a.merged_email}-${a.original_client_name}`}>{a.original_client_name} · {a.merged_email}</p>)}</Section>}</>;
}
export function ProviderEmails() {return <ProviderPage title="Emails">{(data,reload)=><EmailsBody data={data} reload={reload}/>}</ProviderPage>;}
const templateLabels:Record<string,string>={booking_confirmation_client:'Confirmation de réservation',booking_confirmation_admin:'Confirmation administrateur',booking_confirmation:'Confirmation de réservation',welcome_client:'Bienvenue nouveau client',confirmation:'Confirmation de réservation'};
function MediaEmailSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    mediaEmails().then(value => { if (live) setEnabled(value); }, () => {
      if (live) setError('Impossible de charger tes préférences.');
    });
    return () => { live = false; };
  }, []);
  return <Section title="Notifications vidéo">
    <label className="blade-checkbox"><input type="checkbox" checked={enabled === true} disabled={enabled === null || busy}
      onChange={async e => {
        setBusy(true); setError('');
        try { setEnabled(await mediaEmails(e.target.checked)); }
        catch { setError('Modification impossible. Réessaie.'); }
        finally { setBusy(false); }
      }}/>E-mails likes et commentaires</label>
    <p>Reçois un e-mail par commentaire et un résumé quotidien des likes sur tes vidéos.</p>
    {error && <p role="alert">{error}</p>}
  </Section>;
}
function EmailsBody({data,reload}:{data:ProviderBundle;reload:()=>void}) {
  const [id,setId]=useState(data.templates[0]?.id||'');const template=data.templates.find(t=>t.id===id);
  return <><MediaEmailSetting key={data.provider_id}/><label className="blade-field"><span>Type d’email</span><select value={id} onChange={e=>setId(e.target.value)}>{data.templates.map(t=><option key={t.id} value={t.id}>{templateLabels[t.template_type]||t.template_type}</option>)}</select></label>{template?<TemplateEditor key={`${template.id}-${template.subject}`} data={data} template={template} reload={reload}/>:<EmptyState title="Aucun modèle rattaché" icon="message"/>}</>;
}
function TemplateEditor({data,template,reload}:{data:ProviderBundle;template:ProviderTemplate;reload:()=>void}) {
  const [tab,setTab]=useState('Éditer');const [subject,setSubject]=useState(template.subject);const [html,setHtml]=useState(template.html_content);const [clientId,setClientId]=useState('');const [bookingId,setBookingId]=useState('');const [confirm,setConfirm]=useState(false);const [error,setError]=useState('');const [message,setMessage]=useState('');const [busy,setBusy]=useState(false);
  const client=data.clients.find(c=>c.id===clientId);const booking=data.bookings.find(b=>b.id===bookingId);const dirty=subject!==template.subject||html!==template.html_content;
  const replacements:Record<string,string>={client_name:'Client de démonstration',clientName:'Client de démonstration',service_name:'Prestation de démonstration',serviceName:'Prestation de démonstration',appointment_date:'Date de démonstration',appointmentDate:'Date de démonstration',total_price:'Montant de démonstration'};
  const preview=html.replace(/\{\{\s*(\w+)\s*\}\}/g,(match,key)=>replacements[key]||`[${key} — démonstration]`);
  const actualValues:Record<string,unknown>={clientName:client?.name,client_name:client?.name,clientEmail:client?.email,client_email:client?.email,serviceName:booking?.services?.name,service_name:booking?.services?.name,appointmentDate:booking?.appointment_date,appointment_date:booking?.appointment_date,appointmentTime:booking?.appointment_time,appointment_time:booking?.appointment_time,totalPrice:booking?.total_price,total_price:booking?.total_price,clientAddress:booking?.client_address};
  const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]||c));
  const actualPreview=template.html_content.replace(/\{\{\s*(\w+)\s*\}\}/g,(_m,k)=>escape(actualValues[k]));

  return <><div className="blade-toolbar"><Tabs options={['Éditer','Aperçu']} value={tab} onChange={setTab}/><BladeButton disabled={busy||!dirty} onClick={async()=>{setBusy(true);setError('');try{await saveProviderRecord(data.provider_id,'template',template.id,{subject,html_content:html});setMessage('Modèle enregistré.');reload();}catch(e){setError(e instanceof Error?e.message:'Erreur');}finally{setBusy(false);}}}>Enregistrer</BladeButton></div>{tab==='Éditer'?<div className="blade-local-form"><Field label="Sujet" value={subject} onChange={setSubject}/><Field label="Contenu HTML" value={html} onChange={setHtml} type="textarea"/></div>:<><p className="blade-note">Aperçu avec valeurs de démonstration — aucun envoi.</p><iframe title="Aperçu du modèle" sandbox="" referrerPolicy="no-referrer" srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${preview}`} className="blade-provider-email-preview"/></>}<Status error={error} message={message}/><Section title="Envoi manuel"><label className="blade-field"><span>Destinataire</span><select value={clientId} onChange={e=>{setClientId(e.target.value);setBookingId('');}}><option value="">Sélectionner un client</option>{data.clients.map(c=><option key={c.id} value={c.id}>{c.name} · {c.email}</option>)}</select></label><label className="blade-field"><span>Rendez-vous</span><select value={bookingId} onChange={e=>setBookingId(e.target.value)}><option value="">Sélectionner</option>{data.bookings.filter(b=>b.client_id===clientId).map(b=><option key={b.id} value={b.id}>{fmtDate(b.appointment_date)} · {b.services?.name}</option>)}</select></label><BladeButton disabled={!client||dirty||(!booking&&template.template_type!=='welcome_client')} onClick={()=>setConfirm(true)}>Vérifier l’envoi</BladeButton></Section>{confirm&&client&&<Modal title="Confirmer l’envoi" onClose={()=>setConfirm(false)}><p>Type : {templateLabels[template.template_type]||template.template_type}</p><p>Destinataire : {client.email}</p><p>Sujet : {template.subject}</p><p className="blade-note">L’envoi nécessite l’activation autorisée du service BLADE. Aucun envoi automatique.</p><iframe title="Aperçu avant envoi" sandbox="" referrerPolicy="no-referrer" srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${actualPreview}`} className="blade-provider-email-preview"/><BladeButton variant="default" disabled={busy} onClick={async()=>{setBusy(true);try{await sendProviderEmail(data.provider_id,template.id,client.id,bookingId||null);setConfirm(false);setMessage('Email envoyé.');}catch(e){setError(e instanceof Error?e.message:'Erreur');setConfirm(false);}finally{setBusy(false);}}}>Envoyer cet email</BladeButton></Modal>}</>;
}
function VehicleBody() {
  const account=useSession();
  const [refresh,setRefresh]=useState(0);const state=useProviderVehicle(refresh);const [id,setId]=useState('');const [modal,setModal]=useState('');const [value,setValue]=useState('');const [date,setDate]=useState('');const [operation,setOperation]=useState('');const [cost,setCost]=useState('');const [notes,setNotes]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const vehicle=state.data?.vehicles.find(v=>v.id===id)||state.data?.vehicles[0];const readings=state.data?.readings.filter(r=>r.vehicle_id===vehicle?.id)||[];const latest=readings.find(r=>r.confirmed&&!r.is_replacement);const events=state.data?.events.filter(e=>e.vehicle_id===vehicle?.id)||[];const rules=state.data?.rules.filter(r=>r.vehicle_id===vehicle?.id)||[];
  if(account.ready && (!account.session || account.provider?.status !== 'active')) return <><PageHeading pro title="Mon véhicule"/><EmptyState title={account.session ? 'Espace professionnel réservé' : 'Connexion requise'} icon="user" action={!account.session ? <BladeButton asChild><Link to="/blade/connexion?espace=pro">Se connecter</Link></BladeButton> : undefined}/></>;
  return <><PageHeading pro title="Mon véhicule"/>{state.loading?<p role="status">Chargement…</p>:state.error?<Status error={state.error}/>:!vehicle?<EmptyState title="Aucun véhicule accessible" icon="car"/>:<><label className="blade-field"><span>Véhicule</span><select value={vehicle.id} onChange={e=>setId(e.target.value)}>{state.data?.vehicles.map(v=><option key={v.id} value={v.id}>{v.label||`${v.make||''} ${v.model||''}`}</option>)}</select></label><Section title="Informations"><dl className="blade-key-values">{[['Marque et modèle',`${vehicle.make||''} ${vehicle.model||''}`],['Année',vehicle.model_year],['Kilométrage enregistré',latest?`${latest.value.toLocaleString('fr-FR')} ${latest.unit}`:'À renseigner'],['Statut',vehicle.status],['Notes',vehicle.notes||'À renseigner']].map(([k,v])=><div key={String(k)}><dt>{k}</dt><dd>{v}</dd></div>)}</dl><BladeButton onClick={()=>{setModal('Kilométrage');setValue('');setDate('');}}>Mettre à jour le kilométrage</BladeButton></Section><Section title="Visuel 3D"><BladeVehicle3D make={vehicle.make} model={vehicle.model} year={vehicle.model_year}/></Section><Section title="Entretiens à prévoir">{rules.map(r=>{const due=computeDue(r,events,latest?.unit==='km'?Number(latest.value):null,false);return <div className="blade-provider-maintenance" key={r.id}><div><h3>{r.operation}</h3><p>{due.dueKm!==null?`${due.dueKm.toLocaleString('fr-FR')} km`:'Kilométrage à renseigner'} · {due.dueDate?fmtDate(due.dueDate):'Date à renseigner'}</p><strong>{({overdue:'En retard',due_soon:'Bientôt',ok:'À prévoir',unknown:'À renseigner'})[due.status]}</strong></div><BladeButton onClick={()=>{setModal('Entretien');setOperation(r.id);setDate('');setValue('');setCost('');setNotes('');}}>Marquer réalisé</BladeButton></div>;})}{!rules.length&&<EmptyState compact title="Règles d’entretien à renseigner" icon="car"/>}<p className="blade-note">Bientôt : dans 1 000 km ou 30 jours. En retard : seuil ou date dépassés. Aucun kilométrage futur estimé.</p></Section><Section title="Historique d’entretien" action={<BladeButton onClick={()=>{setModal('Entretien');setOperation('');setDate('');setValue('');setCost('');setNotes('');}}>Ajouter</BladeButton>}>{events.map(e=><p key={e.id}>{fmtDate(e.event_date)} · {e.operation} · {e.odometer??'À renseigner'} {e.odometer_unit} · {e.cost!==null?fmtPrice(e.cost):'Coût à renseigner'} {e.notes}</p>)}</Section><Section title="Relevés du compteur">{readings.map(r=><p key={r.id}>{fmtDate(r.reading_date)} · {r.value.toLocaleString('fr-FR')} {r.unit}</p>)}</Section>{modal&&<Modal title={modal} onClose={()=>setModal('')}><form className="blade-local-form" onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');try{if(value&&(!Number.isFinite(Number(value))||Number(value)<0))throw new Error('Kilométrage invalide.');if(cost&&(!Number.isFinite(Number(cost))||Number(cost)<0))throw new Error('Coût invalide.');if(modal==='Kilométrage'){if(!value)throw new Error('Renseignez le kilométrage.');await saveVehicleReading(vehicle.id,Number(value),vehicle.odometer_unit,date);}else{const rule=rules.find(r=>r.id===operation);await saveVehicleMaintenance({vehicle_id:vehicle.id,rule_id:rule?.id||null,operation:rule?.operation||operation,action_type:rule?.action_type||'entretien',event_date:date,odometer:value?Number(value):null,odometer_unit:vehicle.odometer_unit,cost:cost?Number(cost):null,source:'manual',notes});}setRefresh(n=>n+1);setModal('');}catch(e){setError(e instanceof Error?e.message:'Erreur');}finally{setBusy(false);}}}>{modal==='Entretien'&&<Field label="Opération" value={rules.find(r=>r.id===operation)?.operation||operation} onChange={setOperation} required/>}<Field label="Date" type="date" value={date} onChange={setDate} required/><Field label={`Compteur (${vehicle.odometer_unit})`} type="number" value={value} onChange={setValue} required={modal==='Kilométrage'}/>{modal==='Entretien'&&<><Field label="Coût (€)" type="number" value={cost} onChange={setCost}/><Field label="Notes" type="textarea" value={notes} onChange={setNotes}/></>}<Status error={error}/><BladeButton type="submit" variant="default" disabled={busy}>Enregistrer</BladeButton></form></Modal>}</>}</>;
}
// Suivi du véhicule : fonction des plans Pro et Premium.
export function ProviderVehicle() {
  return <PlanGate need="pro" feature="Le suivi du véhicule"><VehicleBody /></PlanGate>;
}
