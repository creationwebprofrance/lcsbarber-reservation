import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { X } from 'lucide-react';
import { publicVideos } from './data';
import { useMediaUrls } from './customization-data';
import { GalleryMedia } from './gallery-media';
import { ShowLogo } from './landing-sections';
import { MediaSocial } from './media-social';
import { videoFeed, videoUrl } from './video-model';
import './videos.css';

type Feed = Awaited<ReturnType<typeof publicVideos>>;

function Slide({ item, active }: { item: Feed[number]; active: boolean }) {
  const urls = useMediaUrls([item.path, item.logo_path]);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (urls[item.path]) return;
    const timeout = window.setTimeout(() => setUnavailable(true), 10000);
    return () => window.clearTimeout(timeout);
  }, [urls, item.path]);
  return <div className="bl-viewer-frame" ref={el => { if (el) el.inert = !active; }}>
    {urls[item.path] ? <GalleryMedia viewer active={active} path={item.path} url={urls[item.path]}
      settings={item.gallery_media?.[item.path]} label={`Réalisation de ${item.name}`}/>
      : <p>{unavailable ? 'Cette vidéo est indisponible.' : 'Chargement de la vidéo…'}</p>}
    <Link className="bl-viewer-brand" to={`/blade/profil/${item.provider_id}`}>
      <ShowLogo url={item.logo_path ? urls[item.logo_path] : undefined} name={item.name} logoStyle={item.logo_style}/>
      <strong>{item.name}</strong>
    </Link>
    {item.bookable && <Link className="bl-viewer-profile" to={`/blade/client/reserver?pro=${item.provider_id}`}>Réserver</Link>}
    {active && <MediaSocial providerId={item.provider_id} path={item.path} back={videoUrl(item.path)}/>}
  </div>;
}

export function Videos() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const requested = params.get('v');
  const root = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Feed>();
  const [failed, setFailed] = useState(false);
  const [current, setCurrent] = useState(0);
  const [hidden, setHidden] = useState(document.hidden);

  useEffect(() => {
    let live = true;
    publicVideos().then(rows => {
      if (!live) return;
      setItems(videoFeed(rows, requested));
      setCurrent(0);
      root.current?.scrollTo(0, 0);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [requested]);

  useEffect(() => {
    const container = root.current!;
    const visibility = () => setHidden(document.hidden);
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') { navigate('/blade'); return; }
      if (e.target instanceof HTMLInputElement || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      container.scrollBy(0, (e.key === 'ArrowDown' ? 1 : -1) * container.clientHeight);
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('keydown', key);
    };
  }, [navigate]);

  useEffect(() => {
    if (!items?.length) return;
    const container = root.current!;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.intersectionRatio > 0.5) setCurrent(Number((entry.target as HTMLElement).dataset.index));
      }
    }, { root: container, threshold: 0.51 });
    for (const slide of container.children) observer.observe(slide);
    return () => observer.disconnect();
  }, [items]);

  return <div className="blade-app bl-videos">
    <main ref={root} className="bl-viewer" aria-label="Vidéos des professionnels">
      {items?.map((item, index) => <article key={item.path} data-index={index} aria-label={item.name}>
        {(index === current || index === current + 1) && <Slide item={item} active={current === index && !hidden}/>}
      </article>)}
      {!items?.length && <p role="status">{failed ? 'Impossible de charger les vidéos.' : items ? 'Aucune vidéo disponible pour le moment.' : 'Chargement…'}</p>}
    </main>
    <button className="bl-viewer-close" aria-label="Fermer" onClick={() => navigate('/blade')}><X/></button>
  </div>;
}
