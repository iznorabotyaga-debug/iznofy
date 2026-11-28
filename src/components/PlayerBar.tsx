import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Disc3,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  MicVocal,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AudioSource, formatTime, ResolvedStreamInfo, SOURCE_META, Track } from '../types';
import { LyricsView } from './LyricsView';
import { SourceIcon } from './PlatformIcons';
import { VisualizerCanvas } from './VisualizerCanvas';

interface PlayerBarProps {
  currentTrack: Track | null;
  streamInfo: ResolvedStreamInfo | null;
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  isLiked: boolean;
  inspectorOpen: boolean;
  playbackRate?: number;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onVolume: (v: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: (track: Track) => void;
  onSwitchSource: (src: AudioSource) => void;
  onSetPlaybackRate?: (rate: number) => void;
  onOpenInspectorTab: (tab: 'lyrics' | 'stream' | 'queue' | 'eq') => void;
}

type StagePhase = 'closed' | 'entering' | 'open' | 'closing';

export const PlayerBar: React.FC<PlayerBarProps> = ({
  currentTrack,
  streamInfo,
  isPlaying,
  isLoading,
  currentTime,
  duration,
  volume,
  isMuted,
  shuffle,
  repeat,
  isLiked,
  inspectorOpen,
  playbackRate = 1,
  analyserRef,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolume,
  onToggleMute,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onSwitchSource,
  onSetPlaybackRate,
  onOpenInspectorTab,
}) => {
  const [stageMounted, setStageMounted] = useState(false);
  const [stagePhase, setStagePhase] = useState<StagePhase>('closed');
  const [stageTab, setStageTab] = useState<'cover' | 'karaoke'>('karaoke');
  const [lyricsRevealKey, setLyricsRevealKey] = useState(0);

  // Interactive 3D cover tilt + specular glass sheen
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });

  // Touch pull-down-to-close gesture
  const touchStartYRef = useRef<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  // Shared-element FLIP refs between mini dock cover & fullscreen hero cover
  const dockCoverRef = useRef<HTMLDivElement | null>(null);
  const heroCoverAnchorRef = useRef<HTMLDivElement | null>(null);
  const heroCoverFlyRef = useRef<HTMLDivElement | null>(null);
  const originRectRef = useRef<DOMRect | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const activeSource: AudioSource = streamInfo?.activeSource || currentTrack?.source || 'ytmusic';
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const isScrubbingRef = useRef(false);
  const effDuration = Math.max(duration || 0, currentTrack?.duration || 0, 1);
  const shownTime = scrubTime !== null ? scrubTime : currentTime;
  const progressPct = effDuration > 0 ? Math.min(100, (shownTime / effDuration) * 100) : 0;

  const commitScrub = useCallback(
    (val: number) => {
      isScrubbingRef.current = false;
      setScrubTime(null);
      onSeek(val);
    },
    [onSeek]
  );

  const handleScrubStart = useCallback(() => {
    isScrubbingRef.current = true;
    setScrubTime(shownTime);
  }, [shownTime]);

  const handleScrubChange = useCallback(
    (val: number) => {
      if (isScrubbingRef.current) {
        setScrubTime(val);
      } else {
        onSeek(val);
      }
    },
    [onSeek]
  );

  const handleScrubEnd = useCallback(
    (val: number) => {
      if (isScrubbingRef.current) {
        commitScrub(val);
      }
    },
    [commitScrub]
  );

  const openStage = useCallback(
    (mode: 'cover' | 'karaoke') => {
      if (!currentTrack) return;
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (dockCoverRef.current) {
        originRectRef.current = dockCoverRef.current.getBoundingClientRect();
      }
      setStageTab(mode);
      if (mode === 'karaoke') {
        setLyricsRevealKey((k) => k + 1);
      }
      setDragOffsetY(0);
      if (stageMounted) {
        setStagePhase('open');
        return;
      }
      setStageMounted(true);
      setStagePhase('entering');
    },
    [currentTrack, stageMounted]
  );

  const switchStageMode = useCallback((mode: 'cover' | 'karaoke') => {
    setStageTab((prev) => {
      if (prev !== mode && mode === 'karaoke') {
        setLyricsRevealKey((k) => k + 1);
      }
      return mode;
    });
  }, []);

  const closeStage = useCallback(() => {
    if (!stageMounted || stagePhase === 'closing') return;
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });
    setDragOffsetY(0);
    setStagePhase('closing');

    // Reverse FLIP flight: fly hero cover smoothly back into its dock slot!
    const flyEl = heroCoverFlyRef.current;
    const dockEl = dockCoverRef.current;
    const heroEl = heroCoverAnchorRef.current;
    if (flyEl && dockEl && heroEl) {
      const dockRect = dockEl.getBoundingClientRect();
      const heroRect = heroEl.getBoundingClientRect();
      if (dockRect.width > 0 && heroRect.width > 0) {
        const dx = dockRect.left + dockRect.width / 2 - (heroRect.left + heroRect.width / 2);
        const dy = dockRect.top + dockRect.height / 2 - (heroRect.top + heroRect.height / 2);
        const scale = dockRect.width / heroRect.width;
        flyEl.style.transition =
          'transform 430ms cubic-bezier(0.32, 0.72, 0, 1), border-radius 430ms cubic-bezier(0.32, 0.72, 0, 1)';
        flyEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
        flyEl.style.borderRadius = '34px';
      }
    }

    closeTimerRef.current = window.setTimeout(() => {
      setStageMounted(false);
      setStagePhase('closed');
      closeTimerRef.current = null;
    }, 430);
  }, [stageMounted, stagePhase]);

  // Forward FLIP flight on mount: fly cover from mini dock slot -> hero stage slot
  useLayoutEffect(() => {
    if (!stageMounted || stagePhase !== 'entering') return;
    const flyEl = heroCoverFlyRef.current;
    const heroEl = heroCoverAnchorRef.current;
    const originRect = originRectRef.current;

    if (flyEl && heroEl && originRect && originRect.width > 0) {
      const targetRect = heroEl.getBoundingClientRect();
      if (targetRect.width > 0) {
        const dx = originRect.left + originRect.width / 2 - (targetRect.left + targetRect.width / 2);
        const dy = originRect.top + originRect.height / 2 - (targetRect.top + targetRect.height / 2);
        const scale = originRect.width / targetRect.width;

        flyEl.style.transition = 'none';
        flyEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
        flyEl.style.borderRadius = '34px';
        // Force synchronous style flush before starting GPU spring animation
        void flyEl.offsetWidth;
      }
    }

    const raf = window.requestAnimationFrame(() => {
      if (flyEl) {
        flyEl.style.transition =
          'transform 580ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 580ms cubic-bezier(0.22, 1, 0.36, 1)';
        flyEl.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
        flyEl.style.borderRadius = '28px';
      }
      setStagePhase('open');
    });

    return () => window.cancelAnimationFrame(raf);
  }, [stageMounted, stagePhase]);

  // Escape key closes fullscreen stage smoothly
  useEffect(() => {
    if (!stageMounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeStage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stageMounted, closeStage]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleCoverMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width; // 0..1
    const ny = (e.clientY - rect.top) / rect.height; // 0..1
    const ry = (nx - 0.5) * 12; // -6deg..+6deg
    const rx = (0.5 - ny) * 12;
    setTilt({
      rx,
      ry,
      gx: Math.round(nx * 100),
      gy: Math.round(ny * 100),
      active: true,
    });
  };

  const handleCoverMouseLeave = () => {
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });
  };

  const isVisible = stagePhase === 'open';
  const isClosing = stagePhase === 'closing';

  return (
    <>
      {/* Animated Fullscreen Cover Art & Karaoke Stage */}
      {stageMounted && currentTrack && (
        <div
          style={{
            transform: dragOffsetY > 0 ? `translate3d(0, ${dragOffsetY}px, 0)` : undefined,
            transition: dragOffsetY > 0 ? 'none' : 'opacity 420ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
          className={`fixed inset-0 z-50 flex flex-col justify-between p-4 sm:p-7 lg:p-8 overflow-hidden select-none ${
            isVisible && !isClosing ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          {/* Animated Liquid-Glass Ambient Backdrop */}
          <div
            onClick={closeStage}
            style={{
              transition:
                'opacity 520ms cubic-bezier(0.22, 1, 0.36, 1), backdrop-filter 520ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            className={`absolute inset-0 bg-[#04070b]/78 backdrop-blur-3xl ${
              isVisible && !isClosing ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {currentTrack.artwork && (
            <img
              key={`ambient-${currentTrack.id}`}
              src={currentTrack.artwork}
              alt=""
              style={{
                transition:
                  'transform 950ms cubic-bezier(0.22, 1, 0.36, 1), opacity 620ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`absolute inset-0 w-full h-full object-cover blur-[115px] saturate-[185%] pointer-events-none ${
                isVisible && !isClosing
                  ? stageTab === 'cover'
                    ? 'opacity-48 scale-130'
                    : 'opacity-36 scale-125'
                  : 'opacity-0 scale-105'
              }`}
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-black/45 to-black/75 pointer-events-none" />

          {/* Stage Top Bar with Sliding Mode Switcher (Обложка | Караоке) */}
          <div
            onTouchStart={(e) => {
              touchStartYRef.current = e.touches[0]?.clientY ?? null;
            }}
            onTouchMove={(e) => {
              if (touchStartYRef.current === null) return;
              const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
              if (delta > 0) setDragOffsetY(Math.min(220, delta * 0.72));
            }}
            onTouchEnd={() => {
              if (dragOffsetY > 75) {
                closeStage();
              } else {
                setDragOffsetY(0);
              }
              touchStartYRef.current = null;
            }}
            style={{
              transition: 'transform 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 420ms ease',
            }}
            className={`relative z-10 flex items-center justify-between gap-3 shrink-0 pb-3 ${
              isVisible && !isClosing ? 'translate-y-0 opacity-100' : '-translate-y-4 opacity-0'
            }`}
          >
            {/* Brand & Quality Pill */}
            <div className="flex items-center gap-2.5 min-w-0">
              <img src="/icon-192.png" alt="IZNOFY" className="w-8 h-8 rounded-xl opacity-90 shrink-0" />
              <div className="min-w-0 hidden sm:block">
                <div className="text-xs font-medium text-white/85 truncate">IZNOFY Stage</div>
                <div className="text-[11px] text-white/45 truncate">
                  {SOURCE_META[activeSource].label} · {streamInfo?.bitrate || 320} kbps
                </div>
              </div>
            </div>

            {/* Unified Sliding-Pill Segmented Switcher: Обложка | Караоке */}
            <div className="relative grid grid-cols-2 items-center iz-glass-pill p-1 rounded-full w-[228px] sm:w-[248px]">
              {/* Physical Sliding Highlight Pill */}
              <div
                style={{
                  transform: stageTab === 'cover' ? 'translate3d(0%, 0, 0)' : 'translate3d(100%, 0, 0)',
                  transition: 'transform 480ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
                className="absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full bg-white text-slate-950 shadow-[0_6px_20px_rgba(255,255,255,0.22)] pointer-events-none"
              />
              <button
                type="button"
                onClick={() => switchStageMode('cover')}
                className={`relative z-10 py-1.5 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-300 cursor-pointer ${
                  stageTab === 'cover' ? 'text-slate-950' : 'text-white/65 hover:text-white'
                }`}
              >
                <Disc3 className="w-3.5 h-3.5" />
                <span>Обложка</span>
              </button>
              <button
                type="button"
                onClick={() => switchStageMode('karaoke')}
                className={`relative z-10 py-1.5 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-300 cursor-pointer ${
                  stageTab === 'karaoke' ? 'text-slate-950' : 'text-white/65 hover:text-white'
                }`}
              >
                <MicVocal className="w-3.5 h-3.5" />
                <span>Караоке</span>
              </button>
            </div>

            {/* Collapse Stage Button */}
            <button
              type="button"
              onClick={closeStage}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full iz-glass-pill hover:bg-white/15 text-white/85 hover:text-white text-xs font-medium transition cursor-pointer"
              title="Свернуть (Esc)"
            >
              <ChevronDown className="w-4 h-4" />
              <span className="hidden sm:inline">Свернуть</span>
            </button>
          </div>

          {/* Main Animated Stage Body: Fluid Morph Between Centered Cover & Split Karaoke */}
          <div className="relative z-10 flex-1 min-h-0 max-w-6xl w-full mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-center overflow-hidden">
            {/* LEFT / CENTER PANE: Hero Cover Art + Tactile Controls */}
            <div
              style={{
                transition:
                  'width 560ms cubic-bezier(0.22, 1, 0.36, 1), transform 520ms cubic-bezier(0.22, 1, 0.36, 1), opacity 440ms cubic-bezier(0.22, 1, 0.36, 1), filter 440ms ease',
              }}
              className={`flex flex-col items-center justify-center text-center space-y-5 shrink-0 ${
                stageTab === 'cover'
                  ? 'w-full h-full lg:w-[480px] opacity-100 translate-x-0 scale-100 blur-0'
                  : 'absolute inset-0 pointer-events-none opacity-0 -translate-x-10 scale-[0.94] blur-[6px] lg:static lg:pointer-events-auto lg:w-[40%] lg:h-auto lg:opacity-100 lg:translate-x-0 lg:scale-100 lg:blur-0'
              }`}
            >
              {/* Hero Cover Anchor & Shared-Element FLIP Flyer */}
              <div
                ref={heroCoverAnchorRef}
                onMouseMove={handleCoverMouseMove}
                onMouseLeave={handleCoverMouseLeave}
                onClick={() => switchStageMode(stageTab === 'cover' ? 'karaoke' : 'cover')}
                title={stageTab === 'cover' ? 'Нажмите, чтобы открыть караоке' : 'Нажмите, чтобы развернуть обложку'}
                style={{
                  transition: 'width 560ms cubic-bezier(0.22, 1, 0.36, 1), height 560ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
                className={`relative cursor-pointer ${
                  stageTab === 'cover'
                    ? 'w-64 h-64 sm:w-80 sm:h-80 xl:w-[356px] xl:h-[356px]'
                    : 'w-52 h-52 sm:w-60 sm:h-60 xl:w-[272px] xl:h-[272px]'
                }`}
              >
                {/* Breathing Luminous Artwork Aura */}
                {currentTrack.artwork && (
                  <img
                    src={currentTrack.artwork}
                    alt=""
                    style={{
                      transition: 'opacity 500ms ease, transform 560ms cubic-bezier(0.22, 1, 0.36, 1)',
                    }}
                    className={`absolute -inset-3 w-[calc(100%+24px)] h-[calc(100%+24px)] object-cover rounded-[36px] blur-2xl saturate-150 pointer-events-none ${
                      isPlaying && isVisible && !isClosing
                        ? 'iz-cover-halo opacity-60'
                        : 'opacity-20 scale-90'
                    }`}
                  />
                )}

                {/* FLIP Flyer Wrapper (receives dock -> stage inverse transform) */}
                <div ref={heroCoverFlyRef} className="relative w-full h-full will-change-transform">
                  {/* Tactile Play/Pause Spring Scale + Interactive 3D Perspective Tilt */}
                  <div
                    key={`cover-card-${currentTrack.id}`}
                    style={{
                      transform: `perspective(960px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg) scale(${
                        isPlaying ? (tilt.active ? 1.025 : 1) : 0.915
                      })`,
                      transition: tilt.active
                        ? 'transform 140ms ease-out, box-shadow 450ms ease'
                        : 'transform 560ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 560ms ease',
                    }}
                    className={`iz-cover-track-pop relative w-full h-full rounded-[28px] overflow-hidden border border-white/15 bg-white/[0.06] ${
                      isPlaying
                        ? 'shadow-[0_32px_72px_-16px_rgba(0,0,0,0.82)]'
                        : 'shadow-[0_18px_40px_-16px_rgba(0,0,0,0.6)]'
                    }`}
                  >
                    <img
                      src={currentTrack.artwork || '/icon-512.png'}
                      alt={currentTrack.title}
                      className="w-full h-full object-cover"
                    />

                    {/* Subtle Glass Specular Reflection */}
                    <div
                      style={{
                        background: `radial-gradient(circle at ${tilt.gx}% ${tilt.gy}%, rgba(255,255,255,${
                          tilt.active ? 0.24 : 0.08
                        }) 0%, rgba(255,255,255,0.02) 45%, transparent 72%)`,
                        transition: 'opacity 300ms ease',
                      }}
                      className="absolute inset-0 pointer-events-none"
                    />
                  </div>
                </div>
              </div>

              {/* Staggered Track Title, Source Switcher, Spectrum & Transport */}
              <div
                style={{
                  transition: 'opacity 380ms ease, transform 460ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
                className={`w-full flex flex-col items-center space-y-4 ${
                  isClosing ? 'opacity-0 translate-y-4' : 'opacity-100 translate-y-0'
                }`}
              >
                <div className="iz-stage-stagger-1 space-y-1 max-w-md px-2">
                  <div className="flex items-center justify-center gap-2">
                    <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-white line-clamp-2">
                      {currentTrack.title}
                    </h2>
                    <button
                      type="button"
                      onClick={() => onToggleLike(currentTrack)}
                      className={`p-1.5 rounded-full transition cursor-pointer shrink-0 ${
                        isLiked ? 'text-emerald-300 scale-110' : 'text-white/35 hover:text-white'
                      }`}
                    >
                      <Heart className={`w-4 h-4 ${isLiked ? 'fill-emerald-300' : ''}`} />
                    </button>
                  </div>
                  <p className="text-sm text-white/55">{currentTrack.artist}</p>
                </div>

                {/* Minimalist Source Switch Pills */}
                <div className="iz-stage-stagger-2 flex flex-wrap justify-center items-center gap-1.5">
                  {(
                    (currentTrack.source === 'local' || activeSource === 'local'
                      ? ['local', 'ytmusic', 'soundcloud', 'audius']
                      : ['ytmusic', 'soundcloud', 'audius']) as AudioSource[]
                  ).map((src) => (
                    <button
                      key={src}
                      onClick={() => onSwitchSource(src)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                        activeSource === src
                          ? 'bg-white/15 border-white/30 text-white'
                          : 'bg-white/[0.04] border-white/[0.08] text-white/55 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <SourceIcon source={src} className="w-3.5 h-3.5" />
                      <span>{SOURCE_META[src].label}</span>
                    </button>
                  ))}
                </div>

                <div className="iz-stage-stagger-2 w-full max-w-xs opacity-85">
                  <VisualizerCanvas analyserRef={analyserRef} isPlaying={isPlaying} height={42} barCount={36} />
                </div>

                <div className="iz-stage-stagger-3 w-full max-w-md space-y-1.5 px-2">
                  <input
                    type="range"
                    min={0}
                    max={effDuration}
                    step={0.25}
                    value={Math.min(shownTime, effDuration)}
                    onPointerDown={handleScrubStart}
                    onChange={(e) => handleScrubChange(Number(e.target.value))}
                    onPointerUp={(e) => handleScrubEnd(Number((e.target as HTMLInputElement).value))}
                    onPointerCancel={() => {
                      isScrubbingRef.current = false;
                      setScrubTime(null);
                    }}
                    className="w-full h-2 bg-white/15 rounded-lg iz-slider cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono-num text-white/45">
                    <span>{formatTime(shownTime)}</span>
                    <span>{formatTime(effDuration)}</span>
                  </div>
                </div>

                <div className="iz-stage-stagger-4 flex items-center gap-6">
                  <button
                    onClick={onPrev}
                    className="p-3 text-white/75 hover:text-white hover:scale-110 active:scale-95 transition cursor-pointer"
                  >
                    <SkipBack className="w-5 h-5 fill-current" />
                  </button>
                  <button
                    onClick={onTogglePlay}
                    className="w-14 h-14 rounded-full bg-white text-slate-950 flex items-center justify-center shadow-[0_12px_32px_rgba(255,255,255,0.28)] hover:scale-105 active:scale-95 transition cursor-pointer"
                  >
                    {isLoading ? (
                      <Loader2 className="w-6 h-6 animate-spin" />
                    ) : isPlaying ? (
                      <Pause className="w-6 h-6 fill-current" />
                    ) : (
                      <Play className="w-6 h-6 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    onClick={onNext}
                    className="p-3 text-white/75 hover:text-white hover:scale-110 active:scale-95 transition cursor-pointer"
                  >
                    <SkipForward className="w-5 h-5 fill-current" />
                  </button>
                </div>
              </div>
            </div>

            {/* RIGHT PANE: Sheer Liquid-Glass Karaoke Stage (Unfurls smoothly with spring physics!) */}
            <div
              style={{
                transition:
                  'width 560ms cubic-bezier(0.22, 1, 0.36, 1), margin 560ms cubic-bezier(0.22, 1, 0.36, 1), transform 520ms cubic-bezier(0.22, 1, 0.36, 1), opacity 440ms cubic-bezier(0.22, 1, 0.36, 1), filter 440ms ease',
              }}
              className={`h-full min-h-0 flex flex-col ${
                stageTab === 'karaoke' && isVisible && !isClosing
                  ? 'w-full lg:w-[58%] lg:ml-8 opacity-100 translate-x-0 translate-y-0 scale-100 blur-0 pointer-events-auto'
                  : 'absolute inset-0 lg:static w-full lg:w-0 lg:ml-0 opacity-0 translate-x-12 translate-y-3 scale-[0.95] blur-[8px] pointer-events-none overflow-hidden'
              }`}
            >
              <div className="h-full min-h-0 rounded-3xl iz-glass-shell p-4 sm:p-6 flex flex-col">
                <LyricsView
                  currentTrack={currentTrack}
                  currentTime={currentTime}
                  duration={effDuration}
                  isPlaying={isPlaying}
                  compact={false}
                  revealKey={lyricsRevealKey}
                  onSeek={onSeek}
                />
              </div>
            </div>
          </div>

          {/* Compact Mobile Transport Bar in Karaoke Mode */}
          <div
            style={{
              transition:
                'max-height 440ms cubic-bezier(0.22, 1, 0.36, 1), opacity 360ms ease, transform 440ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            className={`relative z-10 lg:hidden shrink-0 overflow-hidden ${
              stageTab === 'karaoke' && isVisible && !isClosing
                ? 'max-h-28 pt-3 opacity-100 translate-y-0'
                : 'max-h-0 pt-0 opacity-0 translate-y-4 pointer-events-none'
            }`}
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[11px] font-mono-num text-white/45">
                <span>{formatTime(shownTime)}</span>
                <input
                  type="range"
                  min={0}
                  max={effDuration}
                  step={0.25}
                  value={Math.min(shownTime, effDuration)}
                  onPointerDown={handleScrubStart}
                  onChange={(e) => handleScrubChange(Number(e.target.value))}
                  onPointerUp={(e) => handleScrubEnd(Number((e.target as HTMLInputElement).value))}
                  onPointerCancel={() => {
                    isScrubbingRef.current = false;
                    setScrubTime(null);
                  }}
                  className="flex-1 h-2 bg-white/15 rounded-lg iz-slider cursor-pointer"
                />
                <span>{formatTime(effDuration)}</span>
              </div>
              <div className="flex items-center justify-between">
                <div
                  onClick={() => switchStageMode('cover')}
                  className="flex items-center gap-2.5 min-w-0 pr-3 cursor-pointer"
                >
                  <img
                    src={currentTrack.artwork || '/icon-192.png'}
                    alt=""
                    className="w-9 h-9 rounded-xl object-cover border border-white/10 shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white truncate">{currentTrack.title}</div>
                    <div className="text-[11px] text-white/45 truncate">{currentTrack.artist}</div>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <button onClick={onPrev} className="p-2 text-white/80">
                    <SkipBack className="w-4 h-4 fill-current" />
                  </button>
                  <button
                    onClick={onTogglePlay}
                    className="w-10 h-10 rounded-full bg-white text-slate-950 flex items-center justify-center shadow-md"
                  >
                    {isLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : isPlaying ? (
                      <Pause className="w-4 h-4 fill-current" />
                    ) : (
                      <Play className="w-4 h-4 fill-current ml-0.5" />
                    )}
                  </button>
                  <button onClick={onNext} className="p-2 text-white/80">
                    <SkipForward className="w-4 h-4 fill-current" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating Minimalist Translucent Dock */}
      <footer
        style={{
          transition: 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1), opacity 420ms ease',
        }}
        className={`relative z-30 h-[74px] mx-2 sm:mx-3 mb-2 sm:mb-3 rounded-2xl sm:rounded-3xl iz-glass-dock px-3.5 sm:px-5 flex items-center justify-between gap-3 shrink-0 ${
          stageMounted && !isClosing ? 'scale-[0.985] translate-y-1.5 opacity-60' : 'scale-100 translate-y-0 opacity-100'
        }`}
      >
        {/* Left: Current Track (Click Cover -> Animated Cover Stage!) */}
        <div className="flex items-center gap-3 min-w-0 w-1/3">
          {currentTrack ? (
            <>
              <div
                ref={dockCoverRef}
                onClick={() => openStage('cover')}
                style={{
                  transition: 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease',
                }}
                className={`relative w-11 h-11 rounded-xl overflow-hidden bg-white/[0.06] border border-white/10 shrink-0 cursor-pointer group hover:scale-105 active:scale-95 ${
                  stageMounted ? 'opacity-0 scale-75' : 'opacity-100 scale-100'
                }`}
                title="Развернуть обложку"
              >
                <img
                  src={currentTrack.artwork || '/icon-192.png'}
                  alt={currentTrack.title}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
                  <Maximize2 className="w-3.5 h-3.5 text-white" />
                </div>
              </div>
              <div
                onClick={() => openStage('cover')}
                className="min-w-0 cursor-pointer group"
                title="Открыть обложку трека"
              >
                <div className="text-[13px] font-medium text-white group-hover:text-emerald-200 transition-colors truncate">
                  {currentTrack.title}
                </div>
                <div className="text-[11px] text-white/45 truncate mt-0.5 flex items-center gap-1.5">
                  <SourceIcon source={activeSource} className="w-3 h-3 shrink-0 opacity-75" />
                  <span className="truncate">{currentTrack.artist}</span>
                </div>
              </div>
              <button
                onClick={() => onToggleLike(currentTrack)}
                className={`p-1.5 rounded-full shrink-0 hidden sm:inline-flex transition cursor-pointer ${
                  isLiked ? 'text-emerald-300' : 'text-white/35 hover:text-white'
                }`}
              >
                <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-emerald-300' : ''}`} />
              </button>
            </>
          ) : (
            <div className="flex items-center gap-2.5">
              <img src="/icon-192.png" alt="IZNOFY" className="w-9 h-9 rounded-xl opacity-80" />
              <div className="hidden sm:block">
                <div className="text-xs font-medium text-white/75">IZNOFY</div>
                <div className="text-[11px] text-white/35">Выберите трек</div>
              </div>
            </div>
          )}
        </div>

        {/* Center: Minimalist Transport & Hairline Scrubber */}
        <div className="flex flex-col items-center max-w-lg w-full flex-1">
          <div className="flex items-center gap-3 sm:gap-4">
            <button
              onClick={onToggleShuffle}
              title="Перемешать"
              className={`hidden sm:inline-flex p-1.5 rounded-full transition cursor-pointer ${
                shuffle ? 'text-emerald-300 bg-white/[0.08]' : 'text-white/40 hover:text-white'
              }`}
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={onPrev}
              disabled={!currentTrack}
              className="p-1.5 text-white/75 hover:text-white disabled:opacity-25 transition cursor-pointer"
            >
              <SkipBack className="w-4 h-4 fill-current" />
            </button>

            <button
              onClick={onTogglePlay}
              disabled={!currentTrack}
              className="w-9 h-9 rounded-full bg-white text-slate-950 flex items-center justify-center shadow-md hover:scale-105 active:scale-95 disabled:opacity-30 transition cursor-pointer"
            >
              {isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              onClick={onNext}
              disabled={!currentTrack}
              className="p-1.5 text-white/75 hover:text-white disabled:opacity-25 transition cursor-pointer"
            >
              <SkipForward className="w-4 h-4 fill-current" />
            </button>

            <button
              onClick={onCycleRepeat}
              title="Повтор"
              className={`hidden sm:inline-flex p-1.5 rounded-full transition cursor-pointer ${
                repeat !== 'off' ? 'text-emerald-300 bg-white/[0.08]' : 'text-white/40 hover:text-white'
              }`}
            >
              {repeat === 'one' ? <Repeat1 className="w-3.5 h-3.5" /> : <Repeat className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="w-full flex items-center gap-2.5 mt-0.5">
            <span className="text-[10px] font-mono-num text-white/35 w-8 text-right">
              {formatTime(shownTime)}
            </span>
            <div className="relative flex-1 h-6 flex items-center group cursor-pointer">
              <div className="w-full h-[3px] group-hover:h-[5px] transition-all rounded-full bg-white/[0.12] overflow-hidden relative">
                <div
                  className="absolute inset-y-0 left-0 bg-white/90 rounded-full"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={effDuration}
                step={0.25}
                value={Math.min(shownTime, effDuration)}
                disabled={!currentTrack}
                onPointerDown={handleScrubStart}
                onChange={(e) => handleScrubChange(Number(e.target.value))}
                onPointerUp={(e) => handleScrubEnd(Number((e.target as HTMLInputElement).value))}
                onPointerCancel={() => {
                  isScrubbingRef.current = false;
                  setScrubTime(null);
                }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
            <span className="text-[10px] font-mono-num text-white/35 w-8">
              {formatTime(effDuration)}
            </span>
          </div>
        </div>

        {/* Right: Cover Button, Karaoke Button, Queue/Inspector & Volume */}
        <div className="flex items-center justify-end gap-1.5 w-1/3">
          {currentTrack && (
            <>
              <button
                onClick={() => openStage('cover')}
                title="Открыть обложку"
                className="hidden xl:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.12] hover:scale-[1.03] active:scale-95 text-white/80 hover:text-white text-xs font-medium transition cursor-pointer"
              >
                <Disc3 className="w-3.5 h-3.5 text-white/75" />
                <span>Обложка</span>
              </button>

              <button
                onClick={() => openStage('karaoke')}
                title="Открыть караоке на весь экран"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.12] hover:scale-[1.03] active:scale-95 text-white/85 hover:text-white text-xs font-medium transition cursor-pointer"
              >
                <MicVocal className="w-3.5 h-3.5 text-emerald-300/90" />
                <span className="hidden sm:inline">Караоке</span>
              </button>

              {onSetPlaybackRate &&
                (currentTrack.kind === 'audiobook' || effDuration >= 900 || Math.abs(playbackRate - 1) > 0.01) && (
                  <button
                    onClick={() => {
                      const steps = [1, 1.25, 1.5, 1.75, 2, 0.75];
                      const curIdx = steps.findIndex((s) => Math.abs(s - playbackRate) < 0.05);
                      const next = steps[(curIdx + 1) % steps.length];
                      onSetPlaybackRate(next);
                    }}
                    title="Скорость воспроизведения"
                    className="px-2.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.12] text-sky-200 text-xs font-mono-num font-semibold transition cursor-pointer"
                  >
                    {playbackRate}x
                  </button>
                )}
            </>
          )}

          <button
            onClick={() => onOpenInspectorTab('queue')}
            title="Очередь и текст"
            className={`p-2 rounded-full transition cursor-pointer ${
              inspectorOpen
                ? 'bg-white/15 text-white'
                : 'text-white/45 hover:text-white hover:bg-white/[0.08]'
            }`}
          >
            <ListMusic className="w-4 h-4" />
          </button>

          <button
            onClick={() => onOpenInspectorTab('eq')}
            title="Эквалайзер и поток"
            className="hidden sm:inline-flex p-2 rounded-full text-white/45 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
          >
            <Sliders className="w-4 h-4" />
          </button>

          <div className="hidden md:flex items-center gap-1.5 pl-1">
            <button
              onClick={onToggleMute}
              className="p-1.5 text-white/45 hover:text-white transition cursor-pointer"
            >
              {isMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={isMuted ? 0 : volume}
              onChange={(e) => onVolume(Number(e.target.value))}
              className="w-18 h-1 bg-white/15 rounded-lg iz-slider"
            />
          </div>
        </div>
      </footer>
    </>
  );
};
