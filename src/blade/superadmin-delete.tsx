import { useEffect, useRef, useState } from 'react';
import { BladeButton, Modal } from './common';
import { adminDelete, adminDeletePreview, type DeletePreview } from './data';

const labels = {
  clients: 'Fiches clients', bookings: 'Rendez-vous', services: 'Services au catalogue',
  prestations: 'Prestations enregistrées', reviews: 'Avis', messages: 'Messages privés', publications: 'Publications',
};

export function DeleteProvider({ id, onClose, onDeleted }: {
  id: string; onClose: () => void; onDeleted: (purged: boolean) => void;
}) {
  const [preview, setPreview] = useState<DeletePreview>();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    adminDeletePreview(id).then(p => { if (alive) setPreview(p); })
      .catch(() => { if (alive) setError('Impossible de charger l’aperçu. Ferme cette fenêtre et réessaie.'); });
    return () => { alive = false; };
  }, [id]);

  const blocked = preview?.blocked_reason || (preview?.stripe_active ? 'Résilie d’abord l’abonnement Stripe.' : '');
  const matches = !!typed.trim() && typed.trim().toLowerCase() === preview?.name.trim().toLowerCase();
  async function remove() {
    if (busy || blocked || !matches) return;
    setBusy(true); setError('');
    try { onDeleted(await adminDelete(id, typed.trim())); }
    catch (e) {
      setError(e instanceof Error ? e.message : 'Suppression non confirmée.');
      setBusy(false);
    }
  }

  return <Modal title="Supprimer le compte" onClose={onClose} busy={busy}>
    <div className="blade-admin-delete" aria-busy={busy}>
      {!preview && !error && <p role="status">Chargement de l’aperçu…</p>}
      {preview && <>
        <p>La suppression de <strong>{preview.name}</strong> est définitive. Pour couper l’accès de façon réversible, utilise « Compte suspendu ».</p>
        {preview.counts.upcoming > 0 && <p role="alert" className="blade-delete-warning">
          <strong>{preview.counts.upcoming} rendez-vous à venir.</strong> Les clients ne sont pas prévenus automatiquement. Contacte-les avant de supprimer ce compte.
        </p>}
        <dl>{Object.entries(labels).map(([key, label]) => <div key={key}>
          <dt>{label}</dt><dd>{preview.counts[key as keyof typeof labels]}</dd>
        </div>)}</dl>
        <p className="blade-note">Le compte de connexion, les échanges avec les autres prestataires, le profil, ses médias, les publications, les cartes de fidélité BLADE, les fiches véhicules et les réglages seront effacés. Les clients gardent leur compte.</p>
        {!blocked && <p className="blade-note">La suppression ne résilie aucun abonnement. Si un paiement est récent, vérifie dans Stripe qu’aucun prélèvement ne reste prévu.</p>}
        {blocked ? <p role="alert" className="blade-delete-warning">{blocked}</p> :
          <label className="blade-field"><span>Retape <strong>{preview.name}</strong> pour confirmer</span>
            <input autoComplete="off" disabled={busy} value={typed} onChange={e => setTyped(e.target.value)}/>
          </label>}
      </>}
      {error && <p role="alert" className="blade-form-error">{error}</p>}
      <div className="blade-inline">
        <BladeButton disabled={busy} onClick={onClose}>Annuler</BladeButton>
        <BladeButton className="blade-delete-submit" variant="default" disabled={!matches || !!blocked || busy} onClick={remove}>
          {busy ? 'Suppression en cours…' : 'Supprimer définitivement'}
        </BladeButton>
      </div>
    </div>
  </Modal>;
}

/** Hors de la ligne du prestataire, qui disparaît dès la suppression SQL. */
export function DeletionResult({ id, purged }: { id: string; purged: boolean }) {
  const [done, setDone] = useState(purged);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => { notice.current?.focus(); }, []);
  async function retry() {
    setBusy(true); setFailed(false);
    try {
      const ok = await adminDelete(id);
      setDone(ok); setFailed(!ok);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <div ref={notice} tabIndex={-1} className="blade-delete-result">
    <p role="status">Compte supprimé. {done ? 'Fichiers effacés.' : 'L’effacement des fichiers reste à terminer.'}</p>
    {!done && <BladeButton disabled={busy} onClick={retry}>{busy ? 'Effacement…' : 'Réessayer d’effacer les fichiers'}</BladeButton>}
    {failed && <p role="alert">Effacement non confirmé. Réessaie dans un instant.</p>}
  </div>;
}
