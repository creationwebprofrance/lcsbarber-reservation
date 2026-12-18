import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Button } from '@/components/ui/button';
import { Plus, Minus, LocateFixed } from 'lucide-react';
import { geocodeProviderCity } from './data';
import { logoPinHtml } from './customization-model';
import { markerLocation, profileBadge, type PublicProvider } from './discovery-model';

type Pin = { provider: PublicProvider; point: L.LatLngLiteral; approximate: boolean };
const noLogos: Record<string, string> = {};

export function OpenMap({ providers, logos = noLogos }: { providers: PublicProvider[]; logos?: Record<string, string> }) {
  const navigate = useNavigate();
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [pins, setPins] = useState<Pin[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    if (!container.current) return;
    const map = L.map(container.current, { zoomControl: false, scrollWheelZoom: false });
    mapRef.current = map;
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    });
    let loaded = false;
    tiles.on('tileload', () => { loaded = true; setStatus('ready'); });
    tiles.on('tileerror', () => { if (!loaded) setStatus('error'); });
    tiles.addTo(map);
    const resize = new ResizeObserver(() => map.invalidateSize());
    resize.observe(container.current);
    return () => { resize.disconnect(); map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPins(null);
    const queue = providers.values();
    const found: Pin[] = [];
    async function locate() {
      while (!cancelled) {
        const provider = queue.next().value;
        if (!provider) return;
        const location = markerLocation(provider);
        if (!location) continue;
        const point = location.point ?? await geocodeProviderCity(location.town);
        if (point) found.push({ provider, point, approximate: !location.point });
      }
    }
    void Promise.all([locate(), locate(), locate()]).then(() => {
      if (!cancelled) setPins(found);
    });
    return () => { cancelled = true; };
  }, [providers]);

  const recenter = () => {
    if (pins?.length) mapRef.current?.fitBounds(pins.map(({ point }): L.LatLngTuple => [point.lat, point.lng]), { padding: [45, 80], maxZoom: 13 });
  };
  useEffect(recenter, [pins]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pins) return;
    const markers = L.layerGroup().addTo(map);
    const groups = new Map<string, Pin[]>();
    for (const pin of pins) {
      const key = `${pin.point.lat},${pin.point.lng}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(pin);
    }
    // Décaler les icônes qui partagent le même point, sans changer les coordonnées.
    for (const group of groups.values()) group.forEach(({ provider: p, point, approximate }, i) => {
      const angle = 2 * Math.PI * i / group.length;
      const radius = group.length === 1 ? 0 : 28 / Math.sin(Math.PI / group.length);
      const x = Math.round(radius * Math.cos(angle)), y = Math.round(radius * Math.sin(angle));
      const badge = profileBadge(p.complete);
      const label = document.createElement('span');
      label.textContent = [p.name, p.city, approximate && 'Position approximative'].filter(Boolean).join(' · ');
      if (badge) {
        const tag = document.createElement('span');
        tag.className = 'blade-incomplete';
        tag.textContent = badge;
        label.append(document.createElement('br'), tag);
      }
      const open = () => navigate(`/blade/profil/${p.provider_id}`);
      const marker = L.marker(point, {
        title: [p.name, p.city, approximate && 'Position approximative', badge].filter(Boolean).join(' · '),
        icon: L.divIcon({ className: 'blade-logo-marker', html: logoPinHtml(logos[p.photo_path ?? ''], p.name, p.logo_style),
          iconSize: [52, 60], iconAnchor: [26 - x, 58 - y] }),
      }).addTo(markers);
      marker.on('click', open);
      marker.bindTooltip(label, { direction: 'top', offset: [x, y - 58], permanent: pins.length === 1,
        className: 'blade-marker-label blade-provider-label', interactive: true });
      marker.getTooltip()?.on('click', open);
    });
    return () => { markers.remove(); };
  }, [pins, logos, navigate]);

  const message = !pins ? 'Recherche des positions…' : !pins.length ? 'Aucune position disponible. Consulte la liste.'
    : status === 'error' ? 'Carte indisponible. Vérifie ta connexion.'
    : status === 'loading' ? 'Chargement de la carte…'
    : pins.length < providers.length ? 'Certains professionnels sont visibles uniquement dans la liste.' : null;
  return <div className="blade-local-map blade-open-map">
    <div ref={container} className="blade-osm-canvas" role="region" aria-label="Carte des professionnels" />
    <div className="blade-osm-controls">
      <Button variant="outline" className="blade-button" aria-label="Zoom avant" disabled={!pins?.length} onClick={() => mapRef.current?.zoomIn()}><Plus size={18} /></Button>
      <Button variant="outline" className="blade-button" aria-label="Zoom arrière" disabled={!pins?.length} onClick={() => mapRef.current?.zoomOut()}><Minus size={18} /></Button>
      <Button variant="outline" className="blade-button" aria-label="Recentrer" disabled={!pins?.length} onClick={recenter}><LocateFixed size={18} /></Button>
    </div>
    {message && <p className="blade-osm-status" role="status">{message}</p>}
    {!!pins?.length && <p className="blade-osm-hint">{pins.some(p => p.approximate) ? 'Positions approximatives · ' : ''}Touche un logo pour voir le profil</p>}
  </div>;
}
