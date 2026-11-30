import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { geocodeProviderCity } from './data';
/** Applique fn à chaque élément, au plus `limit` à la fois, en gardant l'ordre. */
async function mapLimit<T,R>(items:T[],limit:number,fn:(item:T)=>Promise<R>):Promise<R[]> {
  const out:R[]=new Array(items.length);let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const i=next++;out[i]=await fn(items[i]);}}));
  return out;
}
export function ProviderCityMap({ cities }: {cities:{city:string;count:number}[]}) {
  const ref=useRef<HTMLDivElement>(null);const [unavailable,setUnavailable]=useState(false);
  const key=cities.map(c=>`${c.city}=${c.count}`).join('|');
  useEffect(()=>{if(!ref.current||!cities.length)return;const map=L.map(ref.current).setView([46.6,2.5],5);let alive=true;const tiles=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap'}).addTo(map);tiles.on('tileerror',()=>alive&&setUnavailable(true));
    mapLimit(cities,4,async c=>{const point=await geocodeProviderCity(c.city);return point?{...c,...point}:null;}).then(points=>{if(!alive)return;const valid=points.filter((p):p is NonNullable<typeof p>=>p!==null);if(!valid.length){setUnavailable(true);return;}const bounds=L.latLngBounds([]);for(const p of valid){const label=document.createElement('span');label.textContent=`${p.city} · ${p.count} visites`;L.circleMarker([p.lat,p.lng],{radius:8,className:'blade-provider-map-marker'}).addTo(map).bindTooltip(label);bounds.extend([p.lat,p.lng]);}map.fitBounds(bounds,{padding:[30,30],maxZoom:11});}).catch(()=>alive&&setUnavailable(true));return()=>{alive=false;map.remove();};
    // Relancé seulement si les villes ou leurs comptes changent (la liste est recalculée à chaque rendu).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key]);return <><div ref={ref} className="blade-provider-map" aria-label="Carte des villes fréquentées"/>{unavailable&&<p className="blade-note">Carte indisponible ; le classement reste accessible ci-dessous.</p>}</>;
}