import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { relookAsset } from './relook-assets';
import { useBladePreferences } from './preferences';

const tools = ['scissors', 'clipper', 'comb', 'razor'] as const;
// Les emplacements tournent par métier : barber, coiffeuse, lockticien et wigs.
const acc = (name: string) => `/blade/relook/acc-${name}.webp`;
const extraSets = [
  [acc('meches'), acc('natte'), acc('edges'), '/blade/relook/flottant-1.webp'],
  [acc('locks'), acc('wig'), acc('natte'), acc('edges')],
];

// Silhouettes de secours en métal brossé, dans le même cadre carré que les détourages.
function Tool({ name }: { name: typeof tools[number] }) {
  const [src, setSrc] = useState(relookAsset(name));
  if (src) return <img src={src} alt="" onError={() => setSrc(undefined)} />;
  const steel = 'url(#bl-steel)';
  const ebony = 'url(#bl-ebony)';
  return <svg viewBox="0 0 160 160" fill={steel} stroke="#2b1c16" strokeWidth=".7">
    {name === 'scissors' && <g transform="rotate(42 80 80)">
      {['', 'translate(160 0) scale(-1 1)'].map((flip, i) => <g key={i} transform={flip}>
        <path d="M56 2Q57 28 76 81Q97 105 93 118L100 116Q99 103 83 77Z"/>
        <path d="M56 2L83 77L80 80Z" fill="#fff3db" stroke="none"/>
        <ellipse cx="104" cy="127" rx="14" ry="17" fill="none" stroke="#291d18" strokeWidth="7" />
        <ellipse cx="104" cy="126" rx="14" ry="17" fill="none" stroke={steel} strokeWidth="5" />
      </g>)}
      <path d="M45 138Q44 152 33 155Q29 162 44 156L51 142Z"/>
      <circle cx="80" cy="78" r="6"/><circle cx="80" cy="78" r="3" fill="#6a4830"/>
    </g>}
    {name === 'clipper' && <g transform="rotate(28 80 80)">
      <path d="M52 24L108 24L103 62Q97 85 98 135C98 154 62 154 62 135Q63 98 55 65Z" fill={ebony}/>
      <path d="M55 50L60 79L65 136Q80 151 95 136L98 72L103 47L96 62L90 133L71 133L63 57Z"/>
      <path d="M52 21H108V40Q80 89 52 40Z"/>
      <path d="M48 11H112V25H48Z" fill={ebony}/>
      {Array.from({length: 23}, (_,i)=><path key={i} d={`M${49+i*2.75} 8v11`} stroke="#e9d8bd" strokeWidth="1.7"/>)}
      <path d="M51 34L45 64L40 63L45 32Z"/>
      <circle cx="80" cy="44" r="7" fill={ebony}/><circle cx="80" cy="44" r="4"/>
      <rect x="74" y="77" width="12" height="21" rx="6"/><circle cx="80" cy="84" r="4" fill="#261b15"/>
      <path d="M71 113H89M71 117H89M71 121H89" stroke="#e4d4bc"/>
    </g>}
    {name === 'comb' && <g transform="rotate(34 80 80)">
      <rect x="5" y="60" width="150" height="14" rx="6" fill={ebony}/>
      {Array.from({length: 35}, (_,i)=><rect key={i} x={6+i*4.25} y="68" width={i === 0 || i === 34 ? 5 : 2.8} height="32" rx="1.4" fill={steel}/>)}
      <path d="M10 62H149" stroke="#ebcc9d"/>
    </g>}
    {name === 'razor' && <g transform="rotate(-32 80 80)">
      <path d="M11 45H102L135 88L151 92Q159 99 147 99L129 94L104 69H12Z"/>
      <path d="M12 69L18 64H99L104 69Z" fill="#fff5db"/>
      <path d="M134 85Q71 91 18 115Q-2 129 25 133L136 94Z" fill={ebony} stroke="#d4ae81" strokeWidth="2"/>
      <circle cx="132" cy="90" r="4"/><circle cx="19" cy="124" r="3"/>
    </g>}
  </svg>;
}

function HeroPhone({ reduced }: { reduced: boolean }) {
  const { t } = useBladePreferences();
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [src, setSrc] = useState(relookAsset('video') ?? '/blade/hero.mp4');
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const stop = () => setPaused(true);
    document.addEventListener('blade-reader-open', stop);
    return () => document.removeEventListener('blade-reader-open', stop);
  }, []);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (paused || reduced) el.pause();
    let visible = false;
    const sync = () => {
      if (!visible || document.hidden) el.pause();
      else if (!paused && !reduced) void el.play().catch(() => {});
    };
    const retry = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.rl-phone button')) sync();
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio >= .5;
      sync();
    }, { threshold: .5 });
    observer.observe(el);
    document.addEventListener('visibilitychange', sync);
    document.addEventListener('pointerdown', retry, { once: true });
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      document.removeEventListener('pointerdown', retry);
    };
  }, [paused, reduced, src]);
  return <div className="rl-phone">
    <video ref={video} src={src} muted loop playsInline preload="metadata" poster="/blade/hero-poster.jpg"
      aria-label={t('galleryTitle')} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onError={() => setSrc('/blade/hero.mp4')} />
    <button type="button" aria-label={playing ? t('pause') : t('play')} onClick={() => {
      const el = video.current;
      if (!el) return;
      if (el.paused) {
        if (!reduced) setPaused(false);
        void el.play().catch(() => {});
      } else {
        setPaused(true);
        el.pause();
      }
    }}>{playing ? <Pause size={15}/> : <Play size={15}/>}</button>
  </div>;
}

export function HandNote({ text }: { text: string }) {
  return <span className="rl-note" aria-hidden="true">{text}
    <svg viewBox="0 0 94 44" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M90 3C74 25 46 27 49 14C52 2 78 22 9 38M17 27L6 39L22 41"/>
    </svg>
  </span>;
}

export function RelookStage({ reduced, note }: { reduced: boolean; note: string }) {
  const [chair, setChair] = useState(relookAsset('chair'));
  const [set, setSet] = useState(0);
  useEffect(() => {
    if (reduced) { setSet(0); return; }
    const id = window.setInterval(() => { if (!document.hidden) setSet(v => (v + 1) % (extraSets.length + 1)); }, 4500);
    return () => window.clearInterval(id);
  }, [reduced]);
  return <div className={`rl-stage${chair ? ' has-chair' : ''}`}>
    <svg className="rl-word" viewBox="0 0 1000 260" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="bl-steel" x2="95%" y2="20%">
          <stop stopColor="#64452b"/><stop offset=".18" stopColor="#ffedcc"/><stop offset=".35" stopColor="#9b816d"/>
          <stop offset=".55" stopColor="#fff9ef"/><stop offset=".79" stopColor="#8b6a51"/><stop offset="1" stopColor="#fbe1b9"/>
        </linearGradient>
        <linearGradient id="bl-ebony">
          <stop stopColor="#17120f"/><stop offset=".22" stopColor="#675340"/><stop offset=".5" stopColor="#211b18"/>
          <stop offset=".8" stopColor="#070605"/><stop offset="1" stopColor="#97795f"/>
        </linearGradient>
        <linearGradient id="bl-cream" x2="0" y2="1">
          <stop stopColor="#fff9ef"/><stop offset="1" stopColor="#debf9f"/>
        </linearGradient>
      </defs>
      <text x="0" y="240" textLength="992" lengthAdjust="spacingAndGlyphs" fill="url(#bl-cream)">BLADE</text>
    </svg>
    <div className="rl-plinth" aria-hidden="true"><i/></div>
    {tools.map((name, slot) => <span key={name} className={`rl-tool rl-${name}`} aria-hidden="true">
      <span className={`rl-layer${set === 0 ? ' is-on' : ''}`}><Tool name={name}/></span>
      {extraSets.map((list, i) => <img key={i} className={`rl-layer${set === i + 1 ? ' is-on' : ''}`} src={list[slot]} alt="" loading="lazy" />)}
    </span>)}
    {chair && <img className="rl-chair" src={chair} onError={() => setChair(undefined)} alt="" />}
    <HeroPhone reduced={reduced}/>
    <HandNote text={note}/>
  </div>;
}
