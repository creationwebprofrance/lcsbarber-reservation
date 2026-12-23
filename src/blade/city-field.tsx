// Champ « où travailles-tu » : code postal, puis commune à choisir dans la liste officielle.
import { useEffect, useId, useRef, useState } from 'react';
import { cityValue, communesOf, matchCommune, parseCity, type Commune } from './location-model';

export function CityField({ value, onChange, label = 'Commune' }: { value: string; onChange: (v: string) => void; label?: string }) {
  const id = useId();
  const saved = parseCity(value);
  const [cp, setCp] = useState(saved.cp);
  const [list, setList] = useState<Commune[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Dernière valeur envoyée par ce champ : une autre valeur vient du serveur et remplace la saisie.
  const sent = useRef(value);
  useEffect(() => { if (value !== sent.current) { sent.current = value; setCp(parseCity(value).cp); } }, [value]);
  const emit = (v: string) => { sent.current = v; onChange(v); };

  useEffect(() => {
    setList(null); setFailed(false);
    if (cp.length !== 5) return;
    let alive = true;
    communesOf(cp).then(found => {
      if (!alive) return;
      setList(found);
      // Le nom déjà enregistré ou l'unique commune du code postal est repris sans rien redemander.
      const match = matchCommune(found, parseCity(sent.current).name);
      if (match && parseCity(sent.current).cp !== cp) emit(cityValue(match, cp));
    }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cp]);

  const chosen = list && saved.cp === cp ? list.find(c => c.name === matchCommune(list, saved.name)?.name) : undefined;
  return <>
    <div className="blade-field">
      <label htmlFor={`${id}-cp`}>Code postal</label>
      <input id={`${id}-cp`} inputMode="numeric" autoComplete="postal-code" maxLength={5} value={cp} aria-describedby={`${id}-help`} onChange={e => setCp(e.target.value.replace(/\D/g, ''))}/>
    </div>
    <div className="blade-field">
      <label htmlFor={`${id}-city`}>{label}</label>
      {failed
        ? <input id={`${id}-city`} value={saved.name} maxLength={70} onChange={e => emit(e.target.value.trim() ? `${e.target.value} ${cp}` : '')}/>
        : <select id={`${id}-city`} value={chosen?.name ?? ''} disabled={!list?.length} onChange={e => { const c = list?.find(x => x.name === e.target.value); if (c) emit(cityValue(c, cp)); }}>
          <option value="" disabled>{cp.length !== 5 ? 'Indique d’abord ton code postal' : !list ? 'Recherche…' : list.length ? 'Choisis ta commune' : 'Code postal inconnu'}</option>
          {list?.map(c => <option key={c.name} value={c.name}>{c.name} ({c.deptName})</option>)}
        </select>}
    </div>
    <p id={`${id}-help`} className="blade-note blade-field-full" role={value && !chosen ? 'status' : undefined}>
      {failed ? 'La liste des communes ne répond pas : écris le nom exact de ta commune.'
        : list && !list.length ? 'Ce code postal n’existe pas. Vérifie-le.'
        : chosen ? `Ta position sur la carte : ${chosen.name}, ${chosen.deptName}. Seule la commune est placée, jamais ton adresse exacte.`
        : value ? `Enregistré : « ${value} ». Indique ton code postal et ta commune pour être placé au bon endroit sur la carte.`
        : 'Ton code postal et ta commune te placent au bon endroit sur la carte, outre-mer compris.'}
    </p>
  </>;
}
