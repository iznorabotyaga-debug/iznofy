import React, { useEffect, useMemo, useRef } from 'react';
import {
  Compass,
  Flame,
  Heart,
  Loader2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  ThumbsDown,
  Wind,
} from 'lucide-react';
import { Playlist, Track, VibeCharacter, VibeEnergy } from '../types';
import { TrackRow } from './TrackRow';

interface VibeWaveViewProps {
  vibeActive: boolean;
  vibeLoading: boolean;
  vibeTracks: Track[];
  seedArtists: string[];
  likedCount: number;
  character: VibeCharacter;
  energy: VibeEnergy;
  focusArtist: string;
  currentTrack: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  likedIds: Set<string>;
  offlineIds?: Set<string>;
  playlists: Playlist[];
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  onStartOrToggleVibe: () => void;
  onRefreshVibe: (opts?: {
    character?: VibeCharacter;
    energy?: VibeEnergy;
    focusArtist?: string;
    autoPlay?: boolean;
  }) => void;
  onLoadMoreVibe?: () => void;
  onDislikeCurrent: (track: Track) => void;
  onPlayWaveTrack: (track: Track) => void;
  onToggleLike: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onSelectArtist?: (artist: string) => void;
}

const CHARACTER_OPTIONS: { id: VibeCharacter; label: string; hint: string }[] = [
  { id: 'balance', label: 'По вайбу', hint: 'Баланс любимого и открытий' },
  { id: 'discovery', label: 'Незнакомое', hint: 'Только новые треки по вкусу' },
  { id: 'familiar', label: 'Любимое', hint: 'Чаще треки из Избранного' },
];

const ENERGY_OPTIONS: {
  id: VibeEnergy;
  label: string;
  colors: [string, string, string];
  icon: React.FC<{ className?: string }>;
}[] = [
  { id: 'any', label: 'Любое', colors: ['#34f5a6', '#38bdf8', '#a7f3d0'], icon: Sparkles },
  { id: 'drive', label: 'Бодрое', colors: ['#fb923c', '#34f5a6', '#f43f5e'], icon: Flame },
  { id: 'chill', label: 'Спокойное', colors: ['#38bdf8', '#818cf8', '#2dd4bf'], icon: Wind },
  { id: 'dark', label: 'Тёмный вайб', colors: ['#c084fc', '#f43f5e', '#2dd4bf'], icon: Moon },
];

export const VibeWaveView: React.FC<VibeWaveViewProps> = ({
  vibeActive,
  vibeLoading,
  vibeTracks,
  seedArtists,
  likedCount,
  character,
  energy,
  focusArtist,
  currentTrack,
  isPlaying,
  isLoading,
  likedIds,
  offlineIds,
  playlists,
  analyserRef,
  onStartOrToggleVibe,
  onRefreshVibe,
  onLoadMoreVibe,
  onDislikeCurrent,
  onPlayWaveTrack,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onSelectArtist,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const activePalette = useMemo(() => {
    return ENERGY_OPTIONS.find((e) => e.id === energy)?.colors || ENERGY_OPTIONS[0].colors;
  }, [energy]);

  const isWavePlaying = vibeActive && isPlaying;

  // 60fps Audio-Reactive Liquid-Light Vibe Orb (like Yandex Моя волна in translucent glass style)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let phase = 0;
    let smoothBass = 0;
    let smoothHigh = 0;
    const freqBuf = new Uint8Array(64);

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = 300;
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      let targetBass = isWavePlaying ? 0.34 + 0.16 * Math.sin(phase * 2.3) : 0.08;
      let targetHigh = isWavePlaying ? 0.24 + 0.12 * Math.cos(phase * 3.1) : 0.05;

      const analyser = analyserRef.current;
      if (analyser && isWavePlaying) {
        try {
          analyser.getByteFrequencyData(freqBuf);
          let lowSum = 0;
          for (let i = 0; i < 8; i++) lowSum += freqBuf[i];
          let hiSum = 0;
          for (let i = 12; i < 32; i++) hiSum += freqBuf[i];
          const realLow = lowSum / (8 * 255);
          const realHi = hiSum / (20 * 255);
          if (realLow > 0.02 || realHi > 0.02) {
            targetBass = realLow;
            targetHigh = realHi;
          }
        } catch {
          // fallback to organic breathing pulse
        }
      }

      smoothBass += (targetBass - smoothBass) * 0.14;
      smoothHigh += (targetHigh - smoothHigh) * 0.14;
      phase += isWavePlaying ? 0.026 + smoothBass * 0.035 : 0.009;

      const cx = size / 2;
      const cy = size / 2;
      const baseR = 86 + smoothBass * 22;

      // Soft outer atmospheric glow
      const outerGlow = ctx.createRadialGradient(cx, cy, baseR * 0.25, cx, cy, baseR * 1.55);
      outerGlow.addColorStop(0, `${activePalette[0]}44`);
      outerGlow.addColorStop(0.52, `${activePalette[1]}22`);
      outerGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = outerGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 1.55, 0, Math.PI * 2);
      ctx.fill();

      // 3 organic harmonic liquid-wave rings
      for (let layer = 0; layer < 3; layer++) {
        const color = activePalette[layer % activePalette.length];
        const rLayer = baseR * (0.86 + layer * 0.11);
        const amp = (isWavePlaying ? 7 + smoothBass * 16 + smoothHigh * 10 : 3.5) * (1 + layer * 0.2);

        ctx.beginPath();
        const steps = 96;
        for (let s = 0; s <= steps; s++) {
          const a = (s / steps) * Math.PI * 2;
          const wave =
            Math.sin(a * 3 + phase * (1.2 + layer * 0.35)) * amp * 0.55 +
            Math.cos(a * 5 - phase * (0.9 + layer * 0.25)) * amp * 0.45;
          const rr = rLayer + wave;
          const x = cx + Math.cos(a) * rr;
          const y = cy + Math.sin(a) * rr;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();

        const grad = ctx.createLinearGradient(cx - rLayer, cy - rLayer, cx + rLayer, cy + rLayer);
        grad.addColorStop(0, `${color}${layer === 0 ? '40' : '22'}`);
        grad.addColorStop(1, `${activePalette[(layer + 1) % 3]}${layer === 0 ? '26' : '12'}`);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.strokeStyle = `${color}${layer === 0 ? '99' : '55'}`;
        ctx.lineWidth = layer === 0 ? 1.8 : 1.15;
        ctx.stroke();
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [activePalette, analyserRef, isWavePlaying]);

  return (
    <div className="max-w-5xl mx-auto space-y-7 pb-8">
      {/* Main Translucent Vibe Stage Card */}
      <div className="relative rounded-3xl iz-card-glass p-6 sm:p-8 overflow-hidden">
        {/* Subtle mood-tinted ambient aura */}
        <div
          style={{
            background: `radial-gradient(circle at 50% 35%, ${activePalette[0]}24 0%, ${activePalette[1]}12 42%, transparent 74%)`,
            transition: 'background 600ms ease',
          }}
          className="absolute inset-0 pointer-events-none"
        />

        <div className="relative z-10 flex flex-col items-center text-center">
          {/* Top Pill Badge */}
          <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full iz-glass-pill text-[11px] font-medium text-white/80 mb-2">
            <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
            <span>
              Бесконечный поток ·{' '}
              {likedCount > 0
                ? `на основе ${likedCount} ${likedCount === 1 ? 'трека' : 'треков'} в Избранном`
                : 'добавляйте ♥ в Избранное для точной подстройки'}
            </span>
          </div>

          {/* Living Vibe Orb + Center Play Trigger */}
          <div className="relative w-[268px] h-[268px] sm:w-[300px] sm:h-[300px] flex items-center justify-center my-1">
            <canvas
              ref={canvasRef}
              className="absolute inset-0 w-full h-full pointer-events-none"
            />

            <button
              type="button"
              onClick={onStartOrToggleVibe}
              disabled={vibeLoading}
              className="group relative z-10 w-36 h-36 sm:w-40 sm:h-40 rounded-full iz-glass-shell hover:scale-105 active:scale-95 transition-all duration-300 flex flex-col items-center justify-center gap-1.5 cursor-pointer shadow-[0_20px_50px_rgba(0,0,0,0.55)]"
            >
              {vibeLoading ? (
                <Loader2 className="w-8 h-8 text-white animate-spin" />
              ) : isWavePlaying ? (
                <Pause className="w-8 h-8 text-white fill-white" />
              ) : (
                <Play className="w-8 h-8 text-white fill-white ml-1 group-hover:scale-110 transition" />
              )}
              <span className="text-sm font-semibold tracking-tight text-white">По вайбу</span>
              <span className="text-[10px] font-medium text-white/55">
                {vibeLoading
                  ? 'Собираем волну...'
                  : isWavePlaying
                    ? 'В эфире'
                    : vibeActive
                      ? 'Пауза'
                      : 'Запустить поток'}
              </span>
            </button>
          </div>

          {/* Currently Playing Wave Track + Instant Like / Dislike Feedback */}
          {vibeActive && currentTrack && (
            <div className="iz-stage-stagger-1 mt-1 mb-4 px-4 py-3 rounded-2xl iz-glass-pill flex flex-wrap items-center justify-center gap-3 max-w-xl">
              <img
                src={currentTrack.artwork || '/icon-192.png'}
                alt=""
                className="w-10 h-10 rounded-xl object-cover border border-white/10 shrink-0"
              />
              <div className="text-left min-w-0 max-w-[230px] sm:max-w-xs">
                <div className="text-xs sm:text-sm font-semibold text-white truncate">
                  {currentTrack.title}
                </div>
                <div className="text-[11px] text-white/50 truncate">
                  {currentTrack.artist}
                  {currentTrack.vibeReason ? ` · ${currentTrack.vibeReason}` : ''}
                </div>
              </div>

              <div className="flex items-center gap-1.5 pl-1">
                <button
                  type="button"
                  onClick={() => onToggleLike(currentTrack)}
                  title="Больше такого в волне (В избранное)"
                  className={`p-2 rounded-full transition cursor-pointer ${
                    likedIds.has(currentTrack.id)
                      ? 'bg-emerald-400/20 text-emerald-300 border border-emerald-300/35'
                      : 'bg-white/[0.06] text-white/65 hover:text-white hover:bg-white/[0.12]'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${likedIds.has(currentTrack.id) ? 'fill-emerald-300' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => onDislikeCurrent(currentTrack)}
                  title="Не мой вайб — пропустить и больше не предлагать"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-white/[0.06] hover:bg-rose-500/20 text-white/65 hover:text-rose-200 text-xs font-medium transition cursor-pointer"
                >
                  <ThumbsDown className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Не мой вайб</span>
                </button>

                <button
                  type="button"
                  onClick={() => onRefreshVibe({ autoPlay: true })}
                  disabled={vibeLoading}
                  title="Пересобрать волну"
                  className="p-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-white/65 hover:text-white transition cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${vibeLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>
          )}

          {/* Wave Tuner Controls (Характер + Настроение, как в Моей волне) */}
          <div className="w-full max-w-2xl space-y-3 pt-2">
            {/* Row 1: Character */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {CHARACTER_OPTIONS.map((opt) => {
                const active = character === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onRefreshVibe({ character: opt.id, autoPlay: true })}
                    title={opt.hint}
                    className={`px-4 py-2 rounded-full text-xs font-medium border transition-all cursor-pointer ${
                      active
                        ? 'bg-white text-slate-950 border-white font-semibold shadow-[0_6px_20px_rgba(255,255,255,0.2)]'
                        : 'bg-white/[0.04] border-white/[0.08] text-white/65 hover:bg-white/[0.09] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Row 2: Energy / Mood */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {ENERGY_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = energy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onRefreshVibe({ energy: opt.id, autoPlay: true })}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border transition-all cursor-pointer ${
                      active
                        ? 'bg-white/[0.15] border-white/30 text-white shadow-sm'
                        : 'bg-white/[0.03] border-white/[0.06] text-white/55 hover:bg-white/[0.08] hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 opacity-85" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Row 3: Taste DNA Seeds from Избранное */}
            {seedArtists.length > 0 && (
              <div className="pt-2 flex flex-wrap items-center justify-center gap-1.5">
                <span className="text-[11px] text-white/40 mr-1">Вкус из Избранного:</span>
                <button
                  type="button"
                  onClick={() => onRefreshVibe({ focusArtist: '', autoPlay: true })}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                    !focusArtist
                      ? 'bg-emerald-400/18 border-emerald-300/35 text-emerald-200'
                      : 'bg-white/[0.03] border-white/[0.07] text-white/55 hover:text-white'
                  }`}
                >
                  Все ♥
                </button>
                {seedArtists.map((art) => {
                  const selected = focusArtist.toLowerCase() === art.toLowerCase();
                  return (
                    <button
                      key={art}
                      type="button"
                      onClick={() =>
                        onRefreshVibe({
                          focusArtist: selected ? '' : art,
                          autoPlay: true,
                        })
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                        selected
                          ? 'bg-emerald-400/20 border-emerald-300/40 text-emerald-100'
                          : 'bg-white/[0.035] border-white/[0.07] text-white/65 hover:bg-white/[0.08] hover:text-white'
                      }`}
                    >
                      <Heart className="w-2.5 h-2.5 text-emerald-300 fill-emerald-300" />
                      <span>{art}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Live Recommended Wave Stream */}
      <section className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Compass className="w-4 h-4 text-emerald-300/85" />
            <h2 className="text-base font-semibold text-white/95">Сейчас в потоке «По вайбу»</h2>
          </div>
          <button
            type="button"
            onClick={() => onRefreshVibe({ autoPlay: false })}
            disabled={vibeLoading}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-white/55 hover:text-white transition cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${vibeLoading ? 'animate-spin' : ''}`} />
            <span>Обновить подборку</span>
          </button>
        </div>

        {vibeLoading && vibeTracks.length === 0 ? (
          <div className="py-14 flex flex-col items-center justify-center gap-2.5 text-white/45 iz-card-glass rounded-3xl">
            <Loader2 className="w-5 h-5 text-emerald-300 animate-spin" />
            <span className="text-xs">Анализируем ваше Избранное и подбираем треки по вайбу...</span>
          </div>
        ) : vibeTracks.length === 0 ? (
          <div className="py-12 px-6 text-center iz-card-glass rounded-3xl space-y-3">
            <p className="text-xs sm:text-sm text-white/55">
              Нажмите большую кнопку «По вайбу» выше — поток соберётся автоматически на основе ваших предпочтений
            </p>
          </div>
        ) : (
          <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
            {vibeTracks.map((tr, i) => (
              <TrackRow
                key={`${tr.id}-${i}`}
                track={tr}
                index={i}
                isActive={currentTrack?.id === tr.id}
                isPlaying={isPlaying}
                isLoading={isLoading}
                isLiked={likedIds.has(tr.id)}
                isOfflineCached={Boolean(offlineIds?.has(tr.id))}
                playlists={playlists}
                onPlay={() => onPlayWaveTrack(tr)}
                onToggleLike={onToggleLike}
                onAddToQueue={onAddToQueue}
                onAddToPlaylist={onAddToPlaylist}
                onSelectArtist={onSelectArtist}
              />
            ))}
            {onLoadMoreVibe && (
              <div className="pt-2 pb-1 flex justify-center">
                <button
                  type="button"
                  onClick={onLoadMoreVibe}
                  disabled={vibeLoading}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-xs font-medium text-white/75 hover:text-white transition cursor-pointer disabled:opacity-50"
                >
                  {vibeLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-300" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-emerald-300" />
                  )}
                  <span>Подгрузить ещё в поток (∞)</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
