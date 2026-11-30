// Ancien écran « Mes horaires » : les disponibilités se gèrent désormais en cliquant sur l'agenda.
// L'adresse reste valable (liens déjà envoyés, favoris) et mène directement à l'agenda.
import { Navigate } from 'react-router-dom';

export function ProHours() { return <Navigate to="/blade/pro/agenda" replace />; }
