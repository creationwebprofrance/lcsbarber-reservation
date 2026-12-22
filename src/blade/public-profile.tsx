import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BladeButton, EmptyState } from './common';
import { profileLink, usePublicPage } from './customization-data';
import { ProviderProfileView } from './brand';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Public provider profile, outside account guards so it can be shared. */
export function PublicProviderProfile() {
  const { id = '' } = useParams();
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  // Le lien accepte le nom court (lcs-barber) ou l’ancien identifiant, remplacé par le nom dans la barre d’adresse.
  const [found, setFound] = useState<{ ref: string; provider: string | null } | null>(null);
  const isId = UUID.test(id);
  useEffect(() => {
    if (found?.ref === id) return;
    let alive = true;
    profileLink(id).then(link => {
      if (!alive) return;
      setFound({ ref: link?.slug ?? id, provider: link?.provider_id ?? null });
      if (link?.slug && link.slug !== id) navigate(`/blade/profil/${link.slug}${search}${hash}`, { replace: true });
    }).catch(() => { if (alive) setFound({ ref: id, provider: null }); });
    return () => { alive = false; };
  }, [id, found, navigate, search, hash]);
  const provider = isId ? id.toLowerCase() : found?.ref === id ? found.provider : undefined;
  return <div className="blade-app"><main className="blade-main">
    <BladeButton asChild><Link to="/blade">BLADE</Link></BladeButton>
    {provider === undefined ? <p role="status">Chargement…</p> : provider ? <Profile key={provider} provider={provider}/> : <NotFound/>}
  </main></div>;
}

const NotFound = () => <EmptyState icon="user" title="Profil introuvable" description="Ce professionnel n’existe pas ou n’est plus actif." />;

function Profile({ provider }: { provider: string }) {
  // ?modele=agenda|vitrine|salon : aperçu d’un modèle de page sans l’enregistrer.
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const state = usePublicPage(provider);
  const name = state.data?.name, city = state.data?.page?.city;
  // Le changement d’adresse remet le titre général : on remet celui du profil.
  useEffect(() => { if (name) document.title = `${name}${city ? ` — ${city}` : ''} | BLADE Hairstyle`; }, [name, city, pathname]);
  if (state.loading) return <p role="status">Chargement…</p>;
  if (!state.data) return <NotFound/>;
  return <ProviderProfileView data={state.data} layout={params.get('modele') ?? (state.data.layout_locked ? 'classique' : undefined)} />;
}
