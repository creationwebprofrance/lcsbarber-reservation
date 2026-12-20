import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { BladeButton } from './common';
import { isVideoPath } from './customization-model';
import { clipBounds, loopTarget, moveBound, type MediaSettings } from './media-settings';
import { MUSIC_LIBRARY } from './music-library';

type Props = {
  path: string; url: string; label: string; settings?: MediaSettings;
  active?: boolean; thumbnail?: boolean; viewer?: boolean; edit?: (settings: MediaSettings) => void;
};

export function GalleryMedia({ path, url, label, settings = {}, active, thumbnail, viewer, edit }: Props) {
  const video = isVideoPath(path);
  const player = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  const [position, setPosition] = useState(0);
  const track = thumbnail ? undefined : MUSIC_LIBRARY.find(t => t.id === settings.music);
  const { start, end } = clipBounds(duration, settings);

  useEffect(() => {
    const el = player.current;
    if (!el || !end) return;
    if (el.currentTime !== start) el.currentTime = start;
    // Pour une vidéo entière, le navigateur sait boucler sans surveillance par image.
    if (start === 0 && end === duration) return;
    let frame: number;
    function check() {
      if (!el.seeking) {
        const target = loopTarget(el.currentTime, { start, end });
        if (target !== null) el.currentTime = target;
      }
      frame = requestAnimationFrame(check);
    }
    function watch() {
      cancelAnimationFrame(frame);
      if (!el.paused) check();
    }
    watch();
    el.addEventListener('play', watch);
    el.addEventListener('pause', watch);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('play', watch);
      el.removeEventListener('pause', watch);
    };
  }, [start, end, duration, url]);

  useEffect(() => {
    const el = player.current;
    if (active === undefined) return;
    const music = audio.current;
    if (!active) {
      el?.pause();
      music?.pause();
      setSound(false);
    } else if (el) {
      el.play().catch(() => {});
    }
    return () => { el?.pause(); music?.pause(); };
  }, [active, url]);

  function playMusic() {
    audio.current?.play().catch(() => { /* Lecture interrompue ou refusée par le navigateur. */ });
  }
  function toggleSound() {
    if (sound) audio.current?.pause();
    else {
      playMusic();
      if (player.current?.paused) player.current.play().catch(() => audio.current?.pause());
    }
    setSound(!sound);
  }
  const media = video
    ? <video ref={player} src={url} aria-label={label} autoPlay={active !== false} playsInline preload="metadata"
        muted={!sound || !!settings.muted} loop={start === 0 && end === duration}
        onLoadedMetadata={e => {
          const el = e.currentTarget;
          setDuration(el.duration);
          const initial = clipBounds(el.duration, settings).start;
          if (initial) el.currentTime = initial;
        }}
        onTimeUpdate={e => {
          const el = e.currentTarget;
          const target = loopTarget(el.currentTime, { start, end });
          if (target !== null && !el.seeking) el.currentTime = target;
          if (viewer) setPosition(el.currentTime);
        }}
        onEnded={e => {
          e.currentTarget.currentTime = start;
          if (active !== false) e.currentTarget.play().catch(() => {});
        }}
        onPlay={e => { if (active === false) { e.currentTarget.pause(); return; } setPlaying(true); if (sound) playMusic(); }}
        onPause={() => { setPlaying(false); audio.current?.pause(); }} />
    : <img src={url} alt={label} loading="lazy" />;
  if (thumbnail) return media;

  return <>
    <div className="blade-clip">
      {media}
      {track && <audio ref={audio} src={track.file} loop preload="none" />}
      {track && (viewer || edit) && <p className="blade-clip-credit">♪ {track.title} {track.artist} (incompetech.com) · {track.license}</p>}
      <div className="blade-clip-controls">
        {video && <button type="button" aria-label={playing ? 'Pause' : 'Lire la vidéo'} onClick={() => {
          const el = player.current;
          if (el.paused) el.play().catch(() => {});
          else el.pause();
        }}>{playing ? <Pause size={17}/> : <Play size={17}/>}</button>}
        {viewer && end > start && <input type="range" min={start} max={end} step="any" value={position}
          aria-label="Position dans le passage" onChange={e => { player.current.currentTime = e.target.valueAsNumber; }}/>}
        {((video && !settings.muted) || track) && <button type="button" onClick={toggleSound}
          aria-label={sound ? 'Désactiver le son' : 'Activer le son'} aria-pressed={sound}>
          {sound ? <Volume2 size={17}/> : <VolumeX size={17}/>}
        </button>}
      </div>
    </div>
    {edit && video && <>
      {end > 0 ? (['start', 'end'] as const).map(side => <label key={side} className="blade-field">
        {side === 'start' ? 'Début' : 'Fin'} · {(side === 'start' ? start : end).toLocaleString('fr-FR')} s
        <input type="range" min={0} max={duration} step="0.01" value={side === 'start' ? start : end}
          onChange={e => edit({ ...settings, ...moveBound({ start, end }, side, e.target.valueAsNumber, duration) })}/>
      </label>) : <small>Durée indisponible</small>}
      <BladeButton type="button" aria-pressed={!!settings.muted} onClick={() => {
        setSound(false);
        audio.current?.pause();
        edit({ ...settings, muted: !settings.muted });
      }}>{settings.muted ? 'Rétablir le son' : 'Couper le son'}</BladeButton>
    </>}
    {edit && MUSIC_LIBRARY.length > 0 && <label className="blade-field">Musique
      <select value={track?.id ?? ''} onChange={e => {
        setSound(false);
        edit({ ...settings, music: e.target.value || undefined });
      }}>
        <option value="">Aucune</option>
        {MUSIC_LIBRARY.map(t => <option key={t.id} value={t.id}>{t.title} — {t.artist}</option>)}
      </select>
    </label>}
  </>;
}

