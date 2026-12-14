import { useState } from 'react';
import { SEARCH_VIEWS } from './request-model';
import { LiveServices, LiveReviews, LiveAvailability, LiveProCard, LiveMyBookings, LiveAdminBookings, LiveClients } from './live';
import { Link, useSearchParams } from 'react-router-dom';
import { MyTripLinks } from './trip';
import { SalonsNearby } from './salon';
import { allowedModes } from '../../supabase/functions/_shared/blade-booking-rules';
import { SALONS_VISIBLE, searchMode } from './model';
import { usePublicPage } from './customization-data';
import { useSession } from './data';
import { NO_TRADE_RESULT, SEARCH_TRADE_TABS, matchesTrade, tradeOfTab } from './trades-model';
import { ProviderProfileView } from './brand';
import { ClientProfileForm } from './profile-form';
import { BladeButton, PageHeading, Section, EmptyState, LocalMap, Tabs, LocalField, SearchField, LocalForm, DisabledAction, Calendar, KeyValues, ResponsiveList, Modal, StatePreview, Icon, ArrowRight, SlidersHorizontal } from './common';

export function ClientSearch() {
  const [params]=useSearchParams(); const askedMode=params.get('mode'); const askedPlace=params.get('q') ?? '';
  const [mode,setMode]=useState(askedMode==='Près de vous'?'Près de vous':'Chez vous'); const [view,setView]=useState(SEARCH_VIEWS[0]); const [filters,setFilters]=useState(false); const [category,setCategory]=useState('Tous'); const { session } = useSession();
  // La liste et la carte affichent actuellement le même prestataire, LCS Barber.
  const lcs = usePublicPage(null);
  const wanted = tradeOfTab(category);
  const requested = searchMode(mode);
  const offered = allowedModes(lcs.data?.page?.booking_modes);
  const otherPlace = mode === 'Chez vous' ? 'Près de vous' : 'Chez vous';
  return <div className="blade-discovery">
    <header className="blade-discovery-heading"><p className="blade-eyebrow">Client / Recherche</p><h1>Votre prochain style est <span>tout près.</span></h1><p className="blade-lead">Chez vous ou près de vous, trouvez votre professionnel.</p></header>
    <section className="blade-discovery-controls" aria-label="Critères de recherche">
      <div className="blade-location-row"><SearchField label="Lieu" placeholder="Ville ou code postal" defaultValue={askedPlace}/><div className="blade-location-action"><BladeButton disabled aria-describedby="blade-location-note" className="blade-signature"><Icon name="pin" size={18}/>Me localiser</BladeButton><small id="blade-location-note">Localisation non connectée.</small></div><BladeButton onClick={()=>setFilters(true)}><SlidersHorizontal size={18}/>Filtres</BladeButton></div>
      <div className="blade-discovery-modes"><Tabs options={[...SEARCH_TRADE_TABS]} value={category} onChange={setCategory}/><div className="blade-place-options" role="group" aria-label="Lieu de prestation">{['Chez vous','Près de vous'].map(place=><BladeButton key={place} className={mode===place?'active':''} aria-pressed={mode===place} onClick={()=>setMode(place)}><Icon name={place==='Chez vous'?'home':'pin'}/><span><strong>{place}</strong><small>{place==='Chez vous'?'Le professionnel se déplace':'Chez le professionnel'}</small></span></BladeButton>)}</div></div>
    </section>
    <div className="blade-results-heading"><h2>Autour de vous</h2><Tabs options={SEARCH_VIEWS} value={view} onChange={setView}/></div>
    <div className="blade-discovery-results">
      {lcs.loading ? <p role="status">Chargement…</p>
        : !lcs.data ? <EmptyState compact title="Aucun professionnel disponible pour le moment"/>
        : wanted && !matchesTrade(lcs.data.trades, wanted) ? <EmptyState compact icon="scissors" title={NO_TRADE_RESULT[wanted]} description="De nouveaux professionnels rejoignent BLADE régulièrement." action={<BladeButton onClick={()=>setCategory('Tous')}>Voir tous les pros</BladeButton>}/>
        : !offered.includes(requested) ? <EmptyState compact icon="pin" title={requested === 'deplacement' ? 'Aucun professionnel ne se déplace chez vous' : 'Aucun professionnel ne reçoit sur place'} action={<BladeButton onClick={() => setMode(otherPlace)}>Rechercher « {otherPlace} »</BladeButton>}/>
        : view === 'Carte' ? <LocalMap mode={requested}/>
        : <section className="blade-nearby" aria-label="Professionnels à proximité"><div className="blade-nearby-filters"><LocalField label="Disponibilité" kind="date"/><LocalField label="Zone d’intervention" options={['Autour de vous']}/></div><p className="blade-nearby-mode"><Icon name={mode==='Chez vous'?'home':'pin'} size={16}/>{mode==='Chez vous'?'Professionnels qui se déplacent chez vous':'Professionnels près de vous'}</p><LiveProCard mode={requested}/></section>}
    </div>
    {SALONS_VISIBLE && mode==='Près de vous' && <SalonsNearby place={askedPlace}/>}
    {!session && <><section className="blade-account-band"><div><Icon name="calendar"/><h2>Un compte, vos rendez-vous au même endroit.</h2></div><BladeButton asChild><Link to="/blade/connexion?espace=client&mode=google">Continuer avec Google <ArrowRight size={16}/></Link></BladeButton></section>
    <div className="blade-secondary-links"><Link to="/blade/client/profil-professionnel">Profil professionnel <ArrowRight size={16}/></Link><Link to="/blade/client/reserver">Réservation <ArrowRight size={16}/></Link></div><StatePreview/></>}
    {filters && <Modal title="Filtres de recherche" onClose={()=>setFilters(false)}><div className="blade-fields"><label className="blade-field"><span>Lieu de prestation</span><select value={mode} onChange={e => setMode(e.target.value)}><option>Chez vous</option><option>Près de vous</option></select></label><LocalField label="Prestation" options={[]}/><LocalField label="Distance maximale (km)" kind="number"/><LocalField label="Date" kind="date"/></div><div className="blade-modal-actions"><BladeButton variant="default" onClick={()=>setFilters(false)}>Afficher les résultats</BladeButton></div></Modal>}
  </div>;
}
export function ProfessionalProfile() { const [params] = useSearchParams(); const pro = params.get('pro'); const state = usePublicPage(pro && /^[0-9a-f-]{36}$/i.test(pro) ? pro : null); return <>{state.loading ? <p role="status">Chargement…</p> : !state.data ? <EmptyState icon="user" title="Profil introuvable"/> : <ProviderProfileView data={state.data}/>}<Link className="blade-text-link" to="/blade/client">Retour à la recherche <ArrowRight size={16}/></Link></>; }
export function Appointments() { const [tab,setTab]=useState('À venir'); return <><PageHeading title="Mes rendez-vous" description="Retrouvez vos rendez-vous et leur suivi."/><MyTripLinks/><LiveMyBookings/><div className="blade-center"><BladeButton variant="default" asChild><Link to="/blade/client">Rechercher un professionnel <ArrowRight size={16}/></Link></BladeButton></div></>; }
export function Messages() { return <><PageHeading title="Messages" description="Vos échanges avec les professionnels"/><div className="blade-two-columns blade-message-layout"><Section title="Rendez-vous"><KeyValues labels={['Professionnel','Prestation','Date','Lieu']}/><EmptyState title="Aucun rendez-vous sélectionné" compact/></Section><Section title="Conversation"><EmptyState icon="message" title="Aucune conversation" description="Aucun destinataire sélectionné."/><form onSubmit={e=>e.preventDefault()}><LocalField label="Votre message" kind="textarea"/><DisabledAction icon="message" reason="Aucun destinataire et aucun service de messagerie connecté.">Envoyer</DisabledAction></form></Section></div></>; }
export function ClientProfile() { return <><PageHeading title="Mon profil" description="Votre compte et vos préférences"/><ClientProfileForm/></>; }
