import { totalMinutes, type DurationFields } from './duration';

type Props = {
  label: string;
  value: DurationFields;
  onChange: (value: DurationFields) => void;
  optional?: boolean;
  serviceName?: string;
};

export function DurationInput({ label, value, onChange, optional, serviceName }: Props) {
  const invalid = totalMinutes(value) === null;
  const field = (key: keyof DurationFields, unit: string) => (
    <label>
      <input type="text" inputMode="numeric" aria-label={key} aria-invalid={invalid}
        value={value[key]} onChange={e => onChange({ ...value, [key]: e.target.value })}/>
      {unit}
    </label>
  );
  return <div className="blade-field blade-duration-input" role="group" aria-label={serviceName ? `${label}, ${serviceName}` : label}>
    <span>{label}</span>
    <div>{field('heures', 'h')}{field('minutes', 'min')}</div>
    {invalid ? <small className="blade-error" role="alert">Utilise des nombres entiers et indique de 0 à 59 minutes.</small>
      : optional && <small>Laisse vide pour garder la même durée.</small>}
  </div>;
}
