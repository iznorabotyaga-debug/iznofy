import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CloudOff,
  Download,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  clearOfflineCache,
  downloadTrackToOfflineCache,
  getAllOfflineSongs,
  getOfflineSettings,
  OfflineCacheSettings,
  OfflineSongRecord,
  removeOfflineSong,
  saveOfflineSettings,
} from '../audio/offlineCacheDb';
import { AudioSource, formatTime, Track } from '../types';

interface OfflineCacheViewProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  likedTracks: Track[];
  fallbackOrder: AudioSource[];
  onPlayTrack: (track: Track, queue?: Track[]) => void;
  onToast?: (msg: string, type?: 'info' | 'success' | 'warn') => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

const QUOTA_PRESETS: Array<{ label: string; bytes: number }> = [
  { label: '512 МБ', bytes: 512 * 1024 * 1024 },
  { label: '1 ГБ', bytes: 1024 * 1024 * 1024 },
  { label: '2 ГБ', bytes: 2 * 1024 * 1024 * 1024 },
  { label: '5 ГБ', bytes: 5 * 1024 * 1024 * 1024 },
  { label: 'Без лимита', bytes: 0 },
];

export const OfflineCacheView: React.FC<OfflineCacheViewProps> = ({
  currentTrack,
  isPlaying,
  likedTracks,
  fallbackOrder,
  onPlayTrack,
  onToast,
}) => {
  const [records, setRecords] = useState<OfflineSongRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<OfflineCacheSettings>(() => getOfflineSettings());
  const [filter, setFilter] = useState('');
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);

  const reload = async () => {
    setLoading(true);
    const list = await getAllOfflineSongs();
    setRecords(list);
    setLoading(false);
  };

  useEffect(() => {
    reload();
    const onChanged = () => {
      reload();
      setSettings(getOfflineSettings());
    };
    const onNet = () => setIsOnline(navigator.onLine);
    window.addEventListener('iznofy-offline-cache-changed', onChanged);
    window.addEventListener('online', onNet);
    window.addEventListener('offline', onNet);
    return () => {
      window.removeEventListener('iznofy-offline-cache-changed', onChanged);
      window.removeEventListener('online', onNet);
      window.removeEventListener('offline', onNet);
    };
  }, []);

  const totalBytes = useMemo(
    () => records.reduce((sum, r) => sum + (r.sizeBytes || 0), 0),
    [records]
  );

  const filteredRecords = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.track.title.toLowerCase().includes(q) ||
        r.track.artist.toLowerCase().includes(q)
    );
  }, [records, filter]);

  const tracksList = useMemo(
    () =>
      filteredRecords.map((r) => ({
        ...r.track,
        artwork: r.artworkDataUrl || r.track.artwork,
        duration: r.duration || r.track.duration,
      })),
    [filteredRecords]
  );

  const cachedIds = useMemo(() => new Set(records.map((r) => r.id)), [records]);
  const missingLiked = useMemo(
    () => likedTracks.filter((t) => t.source !== 'local' && !cachedIds.has(t.id)),
    [likedTracks, cachedIds]
  );

  const handleToggleAutoCache = () => {
    const next = { ...settings, autoCache: !settings.autoCache };
    setSettings(next);
    saveOfflineSettings(next);
    if (onToast) {
      onToast(
        next.autoCache ? 'Автокэширование песен включено' : 'Автокэширование песен отключено',
        'info'
      );
    }
  };

  const handleSetMaxBytes = (bytes: number) => {
    const next = { ...settings, maxBytes: bytes };
    setSettings(next);
    saveOfflineSettings(next);
  };

  const handleDownloadMissingLiked = async () => {
    if (batchProgress || missingLiked.length === 0) return;
    if (!navigator.onLine) {
      onToast?.('Нет подключения к интернету для скачивания', 'warn');
      return;
    }
    setBatchProgress({ done: 0, total: missingLiked.length });
    let ok = 0;
    for (let i = 0; i < missingLiked.length; i++) {
      const success = await downloadTrackToOfflineCache(missingLiked[i], fallbackOrder);
      if (success) ok++;
      setBatchProgress({ done: i + 1, total: missingLiked.length });
    }
    setBatchProgress(null);
    onToast?.(`Сохранено офлайн: ${ok} из ${missingLiked.length} треков`, 'success');
  };

  const handleShufflePlay = () => {
    if (tracksList.length === 0) return;
    const shuffled = [...tracksList].sort(() => Math.random() - 0.5);
    onPlayTrack(shuffled[0], shuffled);
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-3xl iz-glass p-6 md:p-7">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full opacity-25 blur-3xl"
          style={{ background: 'radial-gradient(circle, rgba(52,211,153,0.45), transparent 70%)' }}
        />

        <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-400/15 border border-emerald-300/25 flex items-center justify-center shrink-0">
              <HardDrive className="w-6 h-6 text-emerald-300" />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-xl md:text-2xl font-bold text-white tracking-tight">
                  Офлайн-кэш
                </h1>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                    isOnline
                      ? 'bg-emerald-400/10 text-emerald-200 border-emerald-300/25'
                      : 'bg-amber-400/15 text-amber-200 border-amber-300/30'
                  }`}
                >
                  {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                  {isOnline ? 'Онлайн' : 'Без интернета'}
                </span>
              </div>
              <p className="text-xs md:text-sm text-white/55 mt-1">
                Прослушанные и скачанные треки, тексты и обложки сохраняются на устройстве и играют даже без сети.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {tracksList.length > 0 && (
              <>
                <button
                  onClick={() => onPlayTrack(tracksList[0], tracksList)}
                  className="px-4 py-2.5 rounded-2xl bg-white text-black font-semibold text-xs flex items-center gap-2 hover:bg-white/90 transition cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-black" />
                  <span>Играть всё</span>
                </button>
                <button
                  onClick={handleShufflePlay}
                  className="px-3.5 py-2.5 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.12] text-white/90 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>Перемешать</span>
                </button>
              </>
            )}
            {records.length > 0 && (
              <button
                onClick={() => {
                  clearOfflineCache();
                  onToast?.('Офлайн-кэш очищен', 'info');
                }}
                className="px-3.5 py-2.5 rounded-2xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-400/20 text-rose-200 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Очистить</span>
              </button>
            )}
          </div>
        </div>

        {/* Stats + Controls */}
        <div className="relative grid grid-cols-1 md:grid-cols-3 gap-3 mt-5 pt-5 border-t border-white/[0.08]">
          <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-white/40">Сохранено в кэше</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-white font-mono-num">{records.length}</span>
              <span className="text-xs text-white/50">треков · {formatBytes(totalBytes)}</span>
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-white/90">Автокэш при игре</div>
              <div className="text-[11px] text-white/45 mt-0.5">
                Автоматически сохранять прослушанные песни
              </div>
            </div>
            <button
              onClick={handleToggleAutoCache}
              className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
                settings.autoCache ? 'bg-emerald-400' : 'bg-white/20'
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  settings.autoCache ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-white/40 mb-1.5">
              Лимит кэша
            </div>
            <div className="flex items-center gap-1 flex-wrap">
              {QUOTA_PRESETS.map((p) => (
                <button
                  key={p.label}
                  onClick={() => handleSetMaxBytes(p.bytes)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                    settings.maxBytes === p.bytes
                      ? 'bg-emerald-400/25 text-emerald-200 border border-emerald-300/35'
                      : 'bg-white/[0.05] text-white/60 hover:text-white border border-transparent'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Batch Download Liked */}
        {missingLiked.length > 0 && (
          <div className="mt-3 rounded-2xl bg-emerald-400/[0.07] border border-emerald-300/20 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="text-xs text-emerald-100/85">
              В «Избранном» есть <b>{missingLiked.length}</b> треков, которые ещё не скачаны в офлайн-кэш.
            </div>
            <button
              onClick={handleDownloadMissingLiked}
              disabled={Boolean(batchProgress)}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-300/30 text-emerald-200 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
            >
              {batchProgress ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    Скачивание {batchProgress.done} / {batchProgress.total}...
                  </span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Скачать всё Избранное</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Filter */}
      {records.length > 0 && (
        <div className="relative">
          <Search className="w-4 h-4 text-white/35 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Поиск по сохранённым песням..."
            className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-white/[0.05] border border-white/[0.09] text-sm text-white placeholder-white/35 focus:outline-none focus:border-emerald-300/40"
          />
        </div>
      )}

      {/* List */}
      {loading ? (
        <div className="flex items-center justify-center py-14 text-white/50 text-sm gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" />
          <span>Загружаем кэш...</span>
        </div>
      ) : filteredRecords.length === 0 ? (
        <div className="rounded-3xl iz-glass p-10 text-center space-y-2">
          <CloudOff className="w-8 h-8 text-white/30 mx-auto" />
          <div className="text-sm font-medium text-white/80">
            {records.length === 0 ? 'Офлайн-кэш пока пуст' : 'Ничего не найдено'}
          </div>
          <p className="text-xs text-white/45 max-w-md mx-auto">
            Просто слушайте музыку при включённом автокэше или нажмите значок загрузки рядом с любым треком.
          </p>
        </div>
      ) : (
        <div className="space-y-1">
          {filteredRecords.map((rec, idx) => {
            const tr = tracksList[idx];
            const active = currentTrack?.id === tr.id;
            return (
              <div
                key={rec.id}
                onClick={() => onPlayTrack(tr, tracksList)}
                className={`group flex items-center gap-3.5 px-3.5 py-2.5 rounded-2xl transition cursor-pointer ${
                  active
                    ? 'bg-white/[0.09] border border-white/[0.14]'
                    : 'hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <div className="w-10 h-10 rounded-xl overflow-hidden bg-white/[0.06] shrink-0 border border-white/[0.08]">
                  {tr.artwork ? (
                    <img src={tr.artwork} alt={tr.title} className="w-full h-full object-cover" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className={`text-sm font-medium truncate ${
                      active ? 'text-emerald-300' : 'text-white/92'
                    }`}
                  >
                    {tr.title}
                  </div>
                  <div className="text-xs text-white/45 truncate flex items-center gap-2">
                    <span>{tr.artist}</span>
                    <span className="text-white/25">·</span>
                    <span className="font-mono-num text-[11px] text-white/40">
                      {formatBytes(rec.sizeBytes)}
                    </span>
                    {rec.pinned && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300/85">
                        <CheckCircle2 className="w-3 h-3" /> Закреплён
                      </span>
                    )}
                  </div>
                </div>
                <div className="text-[11px] font-mono-num text-white/40 shrink-0">
                  {tr.duration ? formatTime(tr.duration) : '—:—'}
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeOfflineSong(rec.id);
                  }}
                  title="Удалить из кэша"
                  className="p-1.5 rounded-xl text-white/35 hover:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                {active && isPlaying && (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
