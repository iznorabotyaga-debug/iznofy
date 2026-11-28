import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  Gauge,
  Heart,
  Loader2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  BookProgressEntry,
  formatBookDuration,
  listRecentAudiobooks,
  removeBookProgress,
} from '../audio/audiobooksDb';
import { downloadTrackToOfflineCache, removeOfflineSong } from '../audio/offlineCacheDb';
import { AudiobooksHomeData, AudiobookShelf, AudioSource, Track } from '../types';

interface AudiobooksViewProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  playbackRate: number;
  sleepRemainingSec: number;
  likedIds: Set<string>;
  offlineIds: Set<string>;
  fallbackOrder: AudioSource[];
  onPlayBook: (book: Track, queue?: Track[], startAtSec?: number) => void;
  onTogglePlay: () => void;
  onSetPlaybackRate: (rate: number) => void;
  onSetSleepTimer: (minutes: number) => void;
  onToggleLike: (book: Track) => void;
  onImportLocalFiles: (files: FileList) => void;
  onToast?: (msg: string, type?: 'info' | 'success' | 'warn') => void;
}

const CATEGORIES = [
  { id: 'all', label: 'Все полки' },
  { id: 'classics', label: 'Классика' },
  { id: 'scifi', label: 'Фантастика' },
  { id: 'detective', label: 'Детективы' },
  { id: 'psychology', label: 'Психология' },
  { id: 'night', label: 'Сказки на ночь' },
  { id: 'english', label: 'На английском' },
];

const QUICK_BOOK_CHIPS = [
  'Мастер и Маргарита',
  'Преступление и наказание',
  'Пикник на обочине Стругацкие',
  'Ведьмак Сапковский',
  'Шерлок Холмс',
  'Атомные привычки',
  '1984 Оруэлл',
  'Граф Монте-Кристо',
];

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SLEEP_OPTIONS = [
  { label: 'Выкл', min: 0 },
  { label: '15м', min: 15 },
  { label: '30м', min: 30 },
  { label: '45м', min: 45 },
  { label: '60м', min: 60 },
];

function formatHumanLength(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} ч ${m} мин`;
  if (m > 0) return `${m} мин`;
  return `${s} сек`;
}

export const AudiobooksView: React.FC<AudiobooksViewProps> = ({
  currentTrack,
  isPlaying,
  isLoading,
  playbackRate,
  sleepRemainingSec,
  likedIds,
  offlineIds,
  fallbackOrder,
  onPlayBook,
  onTogglePlay,
  onSetPlaybackRate,
  onSetSleepTimer,
  onToggleLike,
  onImportLocalFiles,
  onToast,
}) => {
  const [shelves, setShelves] = useState<AudiobookShelf[]>([]);
  const [loadingHome, setLoadingHome] = useState(true);
  const [activeCategory, setActiveCategory] = useState('all');
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Track[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [recentBooks, setRecentBooks] = useState<BookProgressEntry[]>(() => listRecentAudiobooks());
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(() => new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadHome = async () => {
    setLoadingHome(true);
    try {
      const r = await fetch('/api/audiobooks/home');
      if (r.ok) {
        const data: AudiobooksHomeData = await r.json();
        setShelves(Array.isArray(data.shelves) ? data.shelves : []);
      }
    } catch {
      // ignore offline
    } finally {
      setLoadingHome(false);
    }
  };

  useEffect(() => {
    loadHome();
    const refreshRecent = () => setRecentBooks(listRecentAudiobooks());
    window.addEventListener('iznofy-book-progress-changed', refreshRecent);
    return () => window.removeEventListener('iznofy-book-progress-changed', refreshRecent);
  }, []);

  const runSearch = async (qStr: string, catId: string) => {
    const trimmed = qStr.trim();
    if (!trimmed && catId === 'all') {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    try {
      const qs = new URLSearchParams();
      if (trimmed) qs.set('q', trimmed);
      if (catId && catId !== 'all') qs.set('category', catId);
      const r = await fetch(`/api/audiobooks/search?${qs.toString()}`);
      if (r.ok) {
        const data = await r.json();
        setSearchResults(Array.isArray(data.books) ? data.books : []);
      }
    } catch {
      onToast?.('Не удалось выполнить поиск аудиокниг', 'warn');
    } finally {
      setSearching(false);
    }
  };

  const handleToggleOfflineBook = async (book: Track) => {
    if (book.source === 'local') return;
    if (offlineIds.has(book.id)) {
      await removeOfflineSong(book);
      onToast?.('Аудиокнига удалена из офлайн-кэша', 'info');
      return;
    }
    if (downloadingIds.has(book.id)) return;
    setDownloadingIds((prev) => new Set(prev).add(book.id));
    onToast?.(`Загружаем «${book.title}» в офлайн-кэш...`, 'info');
    try {
      const ok = await downloadTrackToOfflineCache(book, fallbackOrder);
      onToast?.(
        ok ? `«${book.title}» доступна офлайн` : 'Не удалось скачать аудиокнигу',
        ok ? 'success' : 'warn'
      );
    } finally {
      setDownloadingIds((prev) => {
        const n = new Set(prev);
        n.delete(book.id);
        return n;
      });
    }
  };

  const renderBookCard = (book: Track, list: Track[]) => {
    const active = currentTrack?.id === book.id;
    const isOffline = offlineIds.has(book.id);
    const isDl = downloadingIds.has(book.id);
    const isLiked = likedIds.has(book.id);

    return (
      <div
        key={`${book.id}-${book.category || ''}`}
        onClick={() => (active ? onTogglePlay() : onPlayBook(book, list))}
        className={`group rounded-3xl p-3.5 transition-all cursor-pointer flex flex-col justify-between ${
          active
            ? 'bg-white/[0.11] border border-emerald-300/35 shadow-[0_12px_36px_rgba(16,185,129,0.14)]'
            : 'iz-card-glass hover:bg-white/[0.07]'
        }`}
      >
        <div>
          <div className="relative aspect-[4/3] rounded-2xl overflow-hidden bg-white/[0.05] mb-3 border border-white/[0.08]">
            {book.artwork ? (
              <img
                src={book.artwork}
                alt={book.title}
                loading="lazy"
                className="w-full h-full object-cover group-hover:scale-105 transition duration-500"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-emerald-500/20 to-sky-500/10">
                <BookOpen className="w-8 h-8 text-emerald-300/70" />
              </div>
            )}

            {/* Duration Pill */}
            {book.duration > 0 && (
              <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/65 backdrop-blur-md text-[10px] font-mono-num text-white/90 flex items-center gap-1 border border-white/10">
                <Clock className="w-2.5 h-2.5 text-emerald-300" />
                <span>{formatHumanLength(book.duration)}</span>
              </div>
            )}

            {/* Offline badge */}
            {isOffline && (
              <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-emerald-500/85 text-slate-950 text-[10px] font-semibold flex items-center gap-1">
                <CheckCircle2 className="w-2.5 h-2.5" />
                <span>Офлайн</span>
              </div>
            )}

            {/* Play button */}
            <div
              className={`absolute bottom-2.5 right-2.5 w-10 h-10 rounded-full bg-white text-slate-950 flex items-center justify-center shadow-lg transition ${
                active ? 'opacity-100 scale-100' : 'opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0'
              }`}
            >
              {active && isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : active && isPlaying ? (
                <Pause className="w-4 h-4 fill-slate-950" />
              ) : (
                <Play className="w-4 h-4 fill-slate-950 ml-0.5" />
              )}
            </div>
          </div>

          <div
            className={`text-xs sm:text-[13px] font-semibold line-clamp-2 leading-snug ${
              active ? 'text-emerald-300' : 'text-white/95'
            }`}
          >
            {book.title}
          </div>
          <div className="text-[11px] text-white/50 truncate mt-1">{book.artist}</div>
        </div>

        {/* Actions row */}
        <div
          className="flex items-center justify-between gap-1 pt-2.5 mt-2.5 border-t border-white/[0.06]"
          onClick={(e) => e.stopPropagation()}
        >
          <span className="text-[10px] text-white/40 truncate">
            {book.category || 'Аудиокнига'}
          </span>
          <div className="flex items-center gap-1">
            {book.source !== 'local' && (
              <button
                type="button"
                onClick={() => handleToggleOfflineBook(book)}
                title={isOffline ? 'Удалить из офлайн-кэша' : 'Скачать книгу офлайн'}
                className={`p-1.5 rounded-xl transition cursor-pointer ${
                  isOffline
                    ? 'text-emerald-300 bg-emerald-400/15'
                    : 'text-white/45 hover:text-white hover:bg-white/[0.08]'
                }`}
              >
                {isDl ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-300" />
                ) : isOffline ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => onToggleLike(book)}
              title={isLiked ? 'Убрать из избранного' : 'В избранное'}
              className={`p-1.5 rounded-xl transition cursor-pointer ${
                isLiked
                  ? 'text-emerald-300 bg-emerald-400/15'
                  : 'text-white/45 hover:text-white hover:bg-white/[0.08]'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-emerald-300' : ''}`} />
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-10">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.m4a,.m4b,.ogg,.opus,.flac,.wav"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportLocalFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* Top Glass Hero + Reader Controls (Speed, Sleep Timer, Local Book Import) */}
      <div className="relative rounded-3xl iz-card-glass p-6 sm:p-7 overflow-hidden space-y-5">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-20 w-72 h-72 rounded-full opacity-25 blur-3xl"
          style={{ background: 'radial-gradient(circle, rgba(56,189,248,0.45), transparent 70%)' }}
        />

        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-sky-400/15 border border-sky-300/25 flex items-center justify-center shrink-0">
              <BookOpen className="w-6 h-6 text-sky-300" />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full iz-glass-pill text-[11px] text-sky-200 mb-1">
                <Sparkles className="w-3 h-3 text-sky-300" />
                <span>Автозакладки · Скорость · Таймер сна · Офлайн</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                Аудиокниги
              </h1>
              <p className="text-xs sm:text-sm text-white/55 mt-0.5">
                Тысячи полных книг и рассказов на русском и английском — с сохранением позиции и офлайн-загрузкой.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2.5 rounded-2xl iz-glass-pill hover:bg-white/[0.12] text-xs font-medium text-white/90 flex items-center gap-2 self-start lg:self-auto transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-emerald-300" />
            <span>Загрузить книгу с устройства (.MP3 / .M4B)</span>
          </button>
        </div>

        {/* Search Input + Quick Controls (Speed + Sleep Timer) */}
        <div className="relative grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runSearch(query, activeCategory);
            }}
            className="lg:col-span-6 relative flex gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Найти книгу, автора или чтеца..."
                className="w-full iz-glass-input rounded-2xl pl-10 pr-9 py-2.5 text-sm text-white placeholder:text-white/35 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    if (activeCategory === 'all') setSearchResults(null);
                    else runSearch('', activeCategory);
                  }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="px-4 py-2.5 rounded-2xl bg-white text-slate-950 font-semibold text-xs hover:bg-white/90 transition cursor-pointer shrink-0"
            >
              Найти
            </button>
          </form>

          {/* Playback Speed Control */}
          <div className="lg:col-span-3 rounded-2xl bg-white/[0.04] border border-white/[0.07] px-3 py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-white/55 shrink-0">
              <Gauge className="w-3.5 h-3.5 text-emerald-300" />
              <span>Скорость</span>
            </div>
            <div className="flex items-center gap-0.5 flex-wrap justify-end">
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => onSetPlaybackRate(sp)}
                  className={`px-1.5 py-0.5 rounded-lg text-[11px] font-mono-num transition cursor-pointer ${
                    Math.abs(playbackRate - sp) < 0.01
                      ? 'bg-emerald-400/25 text-emerald-200 border border-emerald-300/35'
                      : 'text-white/55 hover:text-white hover:bg-white/[0.07]'
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>
          </div>

          {/* Sleep Timer Control */}
          <div className="lg:col-span-3 rounded-2xl bg-white/[0.04] border border-white/[0.07] px-3 py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-white/55 shrink-0">
              <Moon className="w-3.5 h-3.5 text-sky-300" />
              <span>
                {sleepRemainingSec > 0 ? formatBookDuration(sleepRemainingSec) : 'Сон'}
              </span>
            </div>
            <div className="flex items-center gap-0.5">
              {SLEEP_OPTIONS.map((opt) => {
                const isActive =
                  opt.min === 0
                    ? sleepRemainingSec === 0
                    : sleepRemainingSec > 0 &&
                      Math.abs(Math.ceil(sleepRemainingSec / 60) - opt.min) <= 15 &&
                      opt.min * 60 >= sleepRemainingSec;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => onSetSleepTimer(opt.min)}
                    className={`px-1.5 py-0.5 rounded-lg text-[11px] transition cursor-pointer ${
                      opt.min === 0 && sleepRemainingSec === 0
                        ? 'text-white/45'
                        : isActive && opt.min > 0
                          ? 'bg-sky-400/25 text-sky-200 border border-sky-300/35'
                          : 'text-white/55 hover:text-white hover:bg-white/[0.07]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Genre Chips + Quick Searches */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setActiveCategory(cat.id);
                  if (cat.id === 'all' && !query.trim()) {
                    setSearchResults(null);
                  } else {
                    runSearch(query, cat.id);
                  }
                }}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                  activeCategory === cat.id
                    ? 'bg-white text-slate-950 border-white font-semibold'
                    : 'bg-white/[0.04] border-white/[0.08] text-white/65 hover:text-white hover:bg-white/[0.08]'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_BOOK_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => {
                  setQuery(chip);
                  runSearch(chip, activeCategory);
                }}
                className="px-2.5 py-1 rounded-full text-[11px] iz-glass-pill hover:bg-white/[0.12] text-white/65 hover:text-white transition cursor-pointer"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Continue Listening Shelf (Bookmarks!) */}
      {recentBooks.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-base font-semibold text-white/95 flex items-center gap-2">
              <Clock className="w-4 h-4 text-emerald-300" />
              <span>Продолжить прослушивание</span>
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {recentBooks.slice(0, 6).map((entry) => {
              const pct =
                entry.durationSec > 0
                  ? Math.min(100, Math.round((entry.positionSec / entry.durationSec) * 100))
                  : 0;
              const isCur = currentTrack?.id === entry.track.id;
              return (
                <div
                  key={entry.track.id}
                  onClick={() =>
                    isCur
                      ? onTogglePlay()
                      : onPlayBook(entry.track, recentBooks.map((r) => r.track), entry.positionSec)
                  }
                  className="p-3.5 rounded-2xl iz-card-glass hover:bg-white/[0.08] transition cursor-pointer flex items-center gap-3.5 group"
                >
                  <div className="w-14 h-14 rounded-xl overflow-hidden bg-white/[0.06] shrink-0 relative border border-white/[0.08]">
                    {entry.track.artwork ? (
                      <img src={entry.track.artwork} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <BookOpen className="w-5 h-5 text-white/50" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-black/35 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                      {isCur && isPlaying ? (
                        <Pause className="w-5 h-5 text-white fill-white" />
                      ) : (
                        <Play className="w-5 h-5 text-white fill-white ml-0.5" />
                      )}
                    </div>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold text-white truncate">
                      {entry.track.title}
                    </div>
                    <div className="text-[11px] text-white/45 truncate">
                      {formatBookDuration(entry.positionSec)}
                      {entry.durationSec > 0 ? ` / ${formatBookDuration(entry.durationSec)}` : ''}
                      {pct > 0 ? ` · ${pct}%` : ''}
                    </div>
                    <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 rounded-full"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeBookProgress(entry.track.id);
                    }}
                    title="Убрать закладку"
                    className="p-1.5 rounded-xl text-white/30 hover:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Search / Category Results OR Curated Shelves */}
      {searching ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-white/50">
          <Loader2 className="w-6 h-6 text-sky-300 animate-spin" />
          <span className="text-xs">Ищем аудиокниги...</span>
        </div>
      ) : searchResults !== null ? (
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-base font-semibold text-white/95">
              Найдено аудиокниг: {searchResults.length}
            </h2>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveCategory('all');
                setSearchResults(null);
              }}
              className="text-xs text-white/50 hover:text-white transition cursor-pointer"
            >
              Сбросить фильтр
            </button>
          </div>
          {searchResults.length === 0 ? (
            <div className="py-12 text-center iz-card-glass rounded-3xl text-sm text-white/45">
              По этому запросу аудиокниги не найдены — попробуйте другое название или автора
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
              {searchResults.map((b) => renderBookCard(b, searchResults))}
            </div>
          )}
        </section>
      ) : loadingHome ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-white/50">
          <Loader2 className="w-6 h-6 text-sky-300 animate-spin" />
          <span className="text-xs">Собираем книжные полки...</span>
        </div>
      ) : shelves.length === 0 ? (
        <div className="py-14 text-center iz-card-glass rounded-3xl space-y-3">
          <BookOpen className="w-8 h-8 text-white/30 mx-auto" />
          <p className="text-sm text-white/55">
            Нет подключения для загрузки новых полок. Загрузите книгу с устройства или откройте сохранённые в «Офлайн-кэше».
          </p>
          <button
            type="button"
            onClick={loadHome}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl iz-glass-pill text-xs text-white/80 hover:text-white cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Повторить</span>
          </button>
        </div>
      ) : (
        <div className="space-y-8">
          {shelves.map((shelf) => (
            <section key={shelf.id} className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-base font-semibold text-white/95">{shelf.title}</h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {shelf.books.slice(0, 8).map((b) => renderBookCard(b, shelf.books))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};
