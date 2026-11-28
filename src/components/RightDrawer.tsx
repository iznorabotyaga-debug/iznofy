import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ListMusic,
  MicVocal,
  Radio,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import {
  AudioSource,
  EQ_PRESETS,
  formatTime,
  ResolvedStreamInfo,
  SOURCE_META,
  Track,
} from '../types';
import { LyricsView } from './LyricsView';
import { SourceIcon } from './PlatformIcons';
import { VisualizerCanvas } from './VisualizerCanvas';

interface RightDrawerProps {
  currentTrack: Track | null;
  streamInfo: ResolvedStreamInfo | null;
  alternatives: Record<AudioSource, Track | null>;
  isPlaying: boolean;
  currentTime: number;
  duration?: number;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  queue: Track[];
  queueIndex: number;
  fallbackOrder: AudioSource[];
  eqPresetId: string;
  eqGains: [number, number, number, number, number];
  initialTab?: 'lyrics' | 'stream' | 'queue' | 'eq';
  onSeek: (sec: number) => void;
  onSwitchSource: (src: AudioSource) => void;
  onSetFallbackOrder: (order: AudioSource[]) => void;
  onPlayQueueIndex: (track: Track) => void;
  onRemoveQueueIndex: (idx: number) => void;
  onApplyPreset: (id: string) => void;
  onChangeBand: (idx: number, gain: number) => void;
  onClose?: () => void;
}

const BAND_LABELS = ['60 Гц', '230 Гц', '910 Гц', '3.6 кГц', '14 кГц'];

export const RightDrawer: React.FC<RightDrawerProps> = ({
  currentTrack,
  streamInfo,
  alternatives,
  isPlaying,
  currentTime,
  duration = 0,
  analyserRef,
  queue,
  queueIndex,
  fallbackOrder,
  eqPresetId,
  eqGains,
  initialTab = 'lyrics',
  onSeek,
  onSwitchSource,
  onSetFallbackOrder,
  onPlayQueueIndex,
  onRemoveQueueIndex,
  onApplyPreset,
  onChangeBand,
  onClose,
}) => {
  const [tab, setTab] = useState<'lyrics' | 'stream' | 'queue' | 'eq'>(initialTab);
  const [revealKey, setRevealKey] = useState(0);

  React.useEffect(() => {
    setTab(initialTab);
    if (initialTab === 'lyrics') {
      setRevealKey((k) => k + 1);
    }
  }, [initialTab]);

  const movePriority = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= fallbackOrder.length) return;
    const copy = [...fallbackOrder];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    onSetFallbackOrder(copy);
  };

  const activeSource: AudioSource = streamInfo?.activeSource || currentTrack?.source || 'ytmusic';
  const tabIndex = tab === 'lyrics' ? 0 : tab === 'stream' ? 1 : tab === 'queue' ? 2 : 3;

  return (
    <aside className="iz-drawer-enter w-full lg:w-80 xl:w-[336px] h-full lg:rounded-3xl iz-glass-shell flex flex-col shrink-0 overflow-hidden">
      {/* Minimalist Frosted Segmented Tabs with Sliding Highlight Pill */}
      <div className="px-3.5 pt-3.5 pb-3 border-b border-white/[0.06] flex items-center justify-between gap-2">
        <div className="relative grid grid-cols-4 bg-white/[0.035] p-1 rounded-full flex-1 border border-white/[0.06]">
          <div
            style={{
              transform: `translate3d(${tabIndex * 100}%, 0, 0)`,
              transition: 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            className="absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/4)] rounded-full bg-white/[0.15] border border-white/[0.12] pointer-events-none"
          />
          <button
            onClick={() => {
              setTab('lyrics');
              setRevealKey((k) => k + 1);
            }}
            className={`relative z-10 flex items-center justify-center gap-1 py-1.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
              tab === 'lyrics' ? 'text-white' : 'text-white/45 hover:text-white/85'
            }`}
          >
            <MicVocal className="w-3 h-3" />
            <span>Текст</span>
          </button>
          <button
            onClick={() => setTab('stream')}
            className={`relative z-10 flex items-center justify-center gap-1 py-1.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
              tab === 'stream' ? 'text-white' : 'text-white/45 hover:text-white/85'
            }`}
          >
            <Radio className="w-3 h-3" />
            <span>Поток</span>
          </button>
          <button
            onClick={() => setTab('queue')}
            className={`relative z-10 flex items-center justify-center gap-1 py-1.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
              tab === 'queue' ? 'text-white' : 'text-white/45 hover:text-white/85'
            }`}
          >
            <ListMusic className="w-3 h-3" />
            <span>Очередь</span>
          </button>
          <button
            onClick={() => setTab('eq')}
            className={`relative z-10 flex items-center justify-center gap-1 py-1.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
              tab === 'eq' ? 'text-white' : 'text-white/45 hover:text-white/85'
            }`}
          >
            <Sliders className="w-3 h-3" />
            <span>Звук</span>
          </button>
        </div>

        {onClose && (
          <button
            onClick={onClose}
            title="Скрыть панель"
            className="p-2 rounded-full iz-glass-pill text-white/55 hover:text-white hover:bg-white/10 transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Tab Content */}
      {tab === 'lyrics' ? (
        <div className="flex-1 min-h-0 p-4 flex flex-col">
          <LyricsView
            currentTrack={currentTrack}
            currentTime={currentTime}
            duration={duration}
            isPlaying={isPlaying}
            compact={true}
            revealKey={revealKey}
            onSeek={onSeek}
          />
        </div>
      ) : (
        <div key={tab} className="iz-stage-stagger-1 flex-1 overflow-y-auto p-4 space-y-5">
          {tab === 'stream' && (
            <>
              {currentTrack ? (
                <>
                  <div className="relative mx-auto w-48 h-48 flex items-center justify-center">
                    <div
                      className={`absolute inset-0 rounded-full border border-white/10 ${
                        isPlaying ? 'animate-pulse-ring' : 'opacity-15'
                      }`}
                    />
                    <div
                      key={currentTrack.id}
                      style={{
                        transition: 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1)',
                      }}
                      className={`iz-cover-track-pop relative w-42 h-42 rounded-2xl overflow-hidden shadow-2xl border border-white/10 ${
                        isPlaying ? 'scale-100' : 'scale-[0.92]'
                      }`}
                    >
                      {currentTrack.artwork ? (
                        <img
                          src={currentTrack.artwork}
                          alt={currentTrack.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full bg-white/10" />
                      )}
                    </div>
                  </div>

                  <div className="text-center space-y-0.5">
                    <h3 className="text-sm font-semibold text-white line-clamp-1">
                      {currentTrack.title}
                    </h3>
                    <p className="text-xs text-white/45 line-clamp-1">{currentTrack.artist}</p>
                  </div>

                  <div className="rounded-2xl iz-card-glass px-3.5 py-3">
                    <div className="flex items-center justify-between text-[10px] font-mono-num text-white/45 mb-2">
                      <span>СПЕКТР</span>
                      <span>
                        {SOURCE_META[activeSource].label} · {streamInfo?.bitrate || 320} kbps
                      </span>
                    </div>
                    <VisualizerCanvas analyserRef={analyserRef} isPlaying={isPlaying} height={42} barCount={30} />
                  </div>

                  <div className="space-y-2">
                    <div className="text-[11px] font-medium text-white/45 px-0.5">
                      Источник потока
                    </div>

                    <div className="space-y-1.5">
                      {(
                        (currentTrack.source === 'local' || activeSource === 'local' || alternatives.local
                          ? ['local', 'ytmusic', 'soundcloud', 'audius']
                          : ['ytmusic', 'soundcloud', 'audius']) as AudioSource[]
                      ).map((src) => {
                        const isCurrent = activeSource === src;
                        const alt = alternatives[src];
                        return (
                          <button
                            key={src}
                            onClick={() => onSwitchSource(src)}
                            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-2xl border text-left transition cursor-pointer ${
                              isCurrent
                                ? 'bg-white/[0.1] border-white/20 text-white'
                                : 'bg-white/[0.025] border-white/[0.06] text-white/65 hover:bg-white/[0.06] hover:text-white'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <SourceIcon source={src} className="w-4 h-4 shrink-0" />
                              <div className="min-w-0">
                                <div className="text-xs font-medium">{SOURCE_META[src].label}</div>
                                <div className="text-[11px] text-white/40 truncate">
                                  {alt ? `${alt.artist} — ${alt.title}` : SOURCE_META[src].roleHint}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0 ${
                                isCurrent
                                  ? 'bg-emerald-300/20 text-emerald-200 border border-emerald-300/30'
                                  : 'bg-white/[0.06] text-white/45'
                              }`}
                            >
                              {isCurrent ? 'Активен' : 'Выбрать'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="py-12 text-center space-y-2.5">
                  <img src="/icon-192.png" alt="IZNOFY" className="w-16 h-16 mx-auto rounded-2xl opacity-85" />
                  <div className="text-sm font-medium text-white/85">Нет активного трека</div>
                  <p className="text-xs text-white/40 leading-relaxed px-3">
                    Выберите любую композицию для просмотра спектра и источника потока
                  </p>
                </div>
              )}

              <div className="pt-3 border-t border-white/[0.06] space-y-2">
                <div className="text-[11px] font-medium text-white/45 px-0.5">
                  Порядок резерва
                </div>
                <div className="space-y-1.5">
                  {fallbackOrder.map((src, idx) => (
                    <div
                      key={src}
                      className="flex items-center justify-between px-3 py-2 rounded-2xl bg-white/[0.025] border border-white/[0.06] text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-4 text-white/35 font-mono-num">{idx + 1}</span>
                        <SourceIcon source={src} className="w-3.5 h-3.5 opacity-85" />
                        <span className="font-medium text-white/80">{SOURCE_META[src].label}</span>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <button
                          onClick={() => movePriority(idx, -1)}
                          disabled={idx === 0}
                          className="p-1 rounded-lg hover:bg-white/10 text-white/45 disabled:opacity-20 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => movePriority(idx, 1)}
                          disabled={idx === fallbackOrder.length - 1}
                          className="p-1 rounded-lg hover:bg-white/10 text-white/45 disabled:opacity-20 cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'queue' && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-white/40 pb-1 px-1">
                В очереди: {queue.length}
              </div>
              {queue.length === 0 ? (
                <div className="text-xs text-white/35 text-center py-10">Очередь пуста</div>
              ) : (
                queue.map((tr, i) => {
                  const active = i === queueIndex;
                  return (
                    <div
                      key={`${tr.id}-${i}`}
                      onClick={() => onPlayQueueIndex(tr)}
                      className={`flex items-center gap-2.5 p-2 rounded-2xl cursor-pointer transition ${
                        active ? 'bg-white/[0.09] border border-white/[0.12]' : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      <img
                        src={tr.artwork || '/favicon.png'}
                        alt=""
                        className="w-9 h-9 rounded-xl object-cover shrink-0 bg-white/5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className={`text-xs font-medium truncate ${active ? 'text-emerald-300' : 'text-white/85'}`}>
                          {tr.title}
                        </div>
                        <div className="text-[11px] text-white/45 truncate">{tr.artist}</div>
                      </div>
                      <span className="text-[10px] font-mono-num text-white/35">
                        {tr.duration ? formatTime(tr.duration) : ''}
                      </span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveQueueIndex(i);
                        }}
                        className="p-1 text-white/35 hover:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === 'eq' && (
            <div className="space-y-5">
              <div>
                <div className="text-[11px] font-medium text-white/45 mb-2 px-0.5">
                  Звуковой профиль
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {EQ_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => onApplyPreset(p.id)}
                      className={`px-3 py-2 rounded-2xl text-xs font-medium border text-left transition cursor-pointer ${
                        eqPresetId === p.id
                          ? 'bg-white/[0.12] border-white/25 text-white'
                          : 'bg-white/[0.03] border-white/[0.06] text-white/60 hover:bg-white/[0.07] hover:text-white'
                      }`}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl iz-card-glass p-4 space-y-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-white/85">Эквалайзер</span>
                  <span className="font-mono-num text-[10px] text-white/40">±12 дБ</span>
                </div>

                <div className="space-y-3">
                  {BAND_LABELS.map((label, idx) => (
                    <div key={label} className="space-y-1">
                      <div className="flex justify-between text-[11px] font-mono-num">
                        <span className="text-white/45">{label}</span>
                        <span className="text-white/85">
                          {eqGains[idx] > 0 ? `+${eqGains[idx]}` : eqGains[idx]} дБ
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={1}
                        value={eqGains[idx]}
                        onChange={(e) => onChangeBand(idx, Number(e.target.value))}
                        className="w-full h-1 rounded-lg bg-white/10 iz-slider"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
