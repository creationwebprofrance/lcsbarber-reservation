// Désinscription des emails de relance d'un prestataire (lien en bas de chaque relance).
// Le jeton aléatoire du lien est la seule donnée envoyée ; la confirmation demande un clic
// pour qu'un antivirus de messagerie qui ouvre le lien ne désinscrive personne.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { BladeButton, BladeLogo, EmptyState, PageHeading } from './common';

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function Unsubscribe() {
  const [params] = useSearchParams();
  const token = params.get('t') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [provider, setProvider] = useState('');
  const confirm = async () => {
    setState('busy');
    const { data, error } = await supabase.rpc('blade_relance_unsubscribe' as never, { p_token: token } as never);
    const r = data as { ok?: boolean; provider?: string } | null;
    if (error || !r?.ok) { setState('error'); return; }
    setProvider(r.provider ?? ''); setState('done');
  };
  return <div className="blade-app"><main className="blade-main" id="blade-content">
    <BladeLogo/>
    <PageHeading title="Désinscription"/>
    {!TOKEN.test(token) || state === 'error'
      ? <EmptyState icon="bell" title="Lien invalide" description="Ce lien de désinscription n’est pas reconnu. Tu peux aussi répondre directement à l’email du professionnel pour ne plus être relancé."/>
      : state === 'done'
        ? <EmptyState icon="bell" title="C’est fait" description={`Tu ne recevras plus d’emails de relance${provider ? ` de ${provider}` : ''}. Les emails liés à tes rendez-vous (confirmation, rappel) restent envoyés.`}/>
        : <EmptyState icon="bell" title="Ne plus recevoir les relances" description="Confirme pour ne plus recevoir les emails de relance de ce professionnel. Les emails liés à tes rendez-vous restent envoyés."
            action={<BladeButton variant="default" disabled={state === 'busy'} onClick={() => { void confirm(); }}>{state === 'busy' ? 'Patiente…' : 'Me désinscrire'}</BladeButton>}/>}
    <p className="blade-note"><Link className="blade-text-link" to="/blade">Retour à l’accueil</Link></p>
  </main></div>;
}
