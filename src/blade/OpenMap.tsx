import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Button } from '@/components/ui/button';
import { Plus, Minus, LocateFixed } from 'lucide-react';
import { geocodeProviderCity } from './data';
import { logoPinHtml } from './customization-model';
import { BrandLogo } from './brand';
import { framingPoints, groupMarkers, markerLocation, profileBadge, unplacedProviders, type PublicProvider } from './discovery-model';

type Pin = { provider: PublicProvider; point: L.LatLngLiteral; approximate: boolean };
const noLogos: Record<string, string> = {};

export function OpenMap({ providers, logos = noLogos }: { providers: PublicProvider[]; logos?: Record<string, string> }) {
  const navigate = useNavigate();
  const uniqueProviders = useMemo(() => Array.from(new Map(providers.map(p => [p.provider_id, p])).values()), [providers]);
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
    const queue = uniqueProviders.values();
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
  }, [uniqueProviders]);

  const recenter = () => {
    if (pins?.length) mapRef.current?.fitBounds(framingPoints(pins.map(({ point }) => point)).map(({ lat, lng }): L.LatLngTuple => [lat, lng]), { padding: [45, 80], maxZoom: 13 });
  };
  useEffect(recenter, [pins]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pins?.length) return;
    const markers = L.layerGroup().addTo(map);
    const addMarker = ({ provider: p, point, approximate }: Pin, x: number, y: number) => {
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
    };
    const draw = () => {
      markers.clearLayers();
      const projected = pins.map(pin => {
        const { x, y } = map.project(pin.point);
        return { pin, x, y };
      });
      for (const group of groupMarkers(projected)) {
        // Centrer l’éventail sur le groupe en conservant les coordonnées de chaque pro.
        const n = group.length;
        const cx = group.reduce((sum, p) => sum + p.x, 0) / n;
        const cy = group.reduce((sum, p) => sum + p.y, 0) / n;
        const radius = n === 1 ? 0 : 32 / Math.sin(Math.PI / n);
        group.forEach(({ pin, x, y }, i) => {
          const angle = 2 * Math.PI * i / n;
          addMarker(pin, Math.round(cx - x + radius * Math.cos(angle)), Math.round(cy - y + radius * Math.sin(angle)));
        });
      }
    };
    draw();
    map.on('zoomend', draw);
    return () => { map.off('zoomend', draw); markers.remove(); };
  }, [pins, logos, navigate]);

  const { missing, unknown } = unplacedProviders(pins ? uniqueProviders : [], new Set(pins?.map(p => p.provider.provider_id)));
  const message = !pins ? 'Recherche des positions…' : !pins.length ? 'Aucune position disponible.'
    : status === 'error' ? 'Carte indisponible. Vérifie ta connexion.'
    : status === 'loading' ? 'Chargement de la carte…'
    : null;
  return <><div className="blade-local-map blade-open-map">
    <div ref={container} className="blade-osm-canvas" role="region" aria-label="Carte des professionnels" />
    <div className="blade-osm-controls">
      <Button variant="outline" className="blade-button" aria-label="Zoom avant" disabled={!pins?.length} onClick={() => mapRef.current?.zoomIn()}><Plus size={18} /></Button>
      <Button variant="outline" className="blade-button" aria-label="Zoom arrière" disabled={!pins?.length} onClick={() => mapRef.current?.zoomOut()}><Minus size={18} /></Button>
      <Button variant="outline" className="blade-button" aria-label="Recentrer" disabled={!pins?.length} onClick={recenter}><LocateFixed size={18} /></Button>
    </div>
    {message && <p className="blade-osm-status" role="status">{message}</p>}
    {!!pins?.length && <p className="blade-osm-hint">{pins.some(p => p.approximate) ? 'Positions approximatives · ' : ''}Touche un logo pour voir le profil</p>}
  </div>
  {([['Sans ville renseignée', missing], ['Sans position', unknown]] as const).map(([title, rows]) =>
    rows.length > 0 && <section key={title} className="blade-map-profiles">
      <h3>{title}</h3>
      <div className="blade-inline">{rows.map(p => {
        const badge = profileBadge(p.complete);
        return <Link key={p.provider_id} to={`/blade/profil/${p.provider_id}`}>
          <BrandLogo name={p.name} url={logos[p.photo_path ?? '']} logoStyle={p.logo_style} />
          <span><strong>{p.name}</strong>
            {p.city?.trim() && <small>{p.city} · Position inconnue</small>}
            {badge && <span className="blade-incomplete">{badge}</span>}
          </span>
        </Link>;
      })}</div>
    </section>)}
  </>;
}
