import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderPlus,
  Loader2,
  Play,
  Search,
  Shuffle,
  X,
} from 'lucide-react';
import { Playlist, Track } from '../types';
import { normalizeArtworkUrl, prewarmTrackResolve } from '../audio/turboPrewarm';
import { YTMusicIcon } from './PlatformIcons';
import { TrackRow } from './TrackRow';

const ytmCatalogMemCache = new Map<string, { tracks: Track[]; nextPage: string; ts: number }>();

interface YTMusicCategory {
  id: string;
  label: string;
  query: string;
  filter: 'music_songs' | 'music_videos';
}

const YTM_CATEGORIES: YTMusicCategory[] = [
  { id: 'ru_top', label: 'Топ Хиты России', query: 'Русские хиты популярные песни', filter: 'music_songs' },
  { id: 'new_2026', label: 'Новинки 2026', query: 'Новинки музыки 2026', filter: 'music_songs' },
  { id: 'global', label: 'Мировые Суперхиты', query: 'The Weeknd Billie Eilish Dua Lipa Bruno Mars Lady Gaga', filter: 'music_songs' },
  { id: 'ru_rock', label: 'Русский Рок', query: 'Кино Три дня дождя Король и Шут Сплин Земфира', filter: 'music_songs' },
  { id: 'ru_rap', label: 'Русский Рэп & Поп', query: 'Miyagi Эндшпиль Баста Macan Скриптонит', filter: 'music_songs' },
  { id: 'phonk', label: 'Phonk & Drift', query: 'DVRST Kordhell Interworld Phonk', filter: 'music_songs' },
  { id: 'postpunk', label: 'Пост-панк & Инди', query: 'Молчат Дома Перемотка Буерак Ploho', filter: 'music_songs' },
  { id: 'electro', label: 'Электроника & House', query: 'Daft Punk Fred again Anyma Gesaffelstein', filter: 'music_songs' },
  { id: 'pop', label: 'Поп-сцена', query: 'Zivert JONY Моя Мишель ANNA ASTI Тринадцать карат', filter: 'music_songs' },
  { id: 'anime_ost', label: 'Аниме & Игры OST', query: 'Anime Opening OST Yoasobi Kenshi Yonezu Ado', filter: 'music_songs' },
  { id: 'lofi', label: 'Lo-Fi & Чилл', query: 'Lofi chill beats study relax', filter: 'music_songs' },
  { id: 'acoustic', label: 'Акустика & Live', query: 'Акустика live гитара русские песни', filter: 'music_videos' },
  { id: 'slowed', label: 'Slowed + Reverb', query: 'slowed reverb hits', filter: 'music_videos' },
  { id: 'retro', label: 'Легенды 90-х и 2000-х', query: 'Хиты 90-х 2000-х Руки Вверх t.A.T.u. Кино', filter: 'music_songs' },
];

interface YTMusicExplorerProps {
  externalArtistQuery?: string | null;
  onClearExternalArtist?: () => void;
  currentTrack: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  likedIds: Set<string>;
  playlists: Playlist[];
  onPlayTrack: (track: Track, queue: Track[]) => void;
  onShufflePlay: (queue: Track[]) => void;
  onToggleLike: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onSaveAsPlaylist: (name: string, tracks: Track[]) => Promise<void>;
}

export const YTMusicExplorer: React.FC<YTMusicExplorerProps> = ({
  externalArtistQuery,
  onClearExternalArtist,
  currentTrack,
  isPlaying,
  isLoading,
  likedIds,
  playlists,
  onPlayTrack,
  onShufflePlay,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onSaveAsPlaylist,
}) => {
  const [activeCatId, setActiveCatId] = useState<string>('ru_top');
  const [queryInput, setQueryInput] = useState<string>('');
  const [activeQuery, setActiveQuery] = useState<string>(YTM_CATEGORIES[0].query);
  const [activeHeading, setActiveHeading] = useState<string>(YTM_CATEGORIES[0].label);
  const [ytFilter, setYtFilter] = useState<'music_songs' | 'music_videos'>('music_songs');

  const [tracks, setTracks] = useState<Track[]>([]);
  const [nextPage, setNextPage] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [savingPlaylist, setSavingPlaylist] = useState<boolean>(false);

  const [suggestions, setSuggestions] = useState<string[]>([]);
  const suggestTimerRef = useRef<number | null>(null);

  const fetchCatalog = useCallback(
    async (q: string, filter: 'music_songs' | 'music_videos', pageToken = '', append = false) => {
      const cleanQ = q.trim();
      if (!cleanQ) return;
      const memKey = `${cleanQ.toLowerCase()}::${filter}`;
      if (!append && !pageToken) {
        const cached = ytmCatalogMemCache.get(memKey);
        if (cached && Date.now() - cached.ts < 300_000 && cached.tracks.length > 0) {
          setTracks(cached.tracks);
          setNextPage(cached.nextPage);
          setLoading(false);
          return;
        }
      }
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      try {
        const params = new URLSearchParams({
          q: cleanQ,
          filter,
        });
        if (pageToken) {
          params.set('nextpage', pageToken);
        }
        const res = await fetch(`/api/ytmusic/catalog?${params.toString()}`);
        if (res.ok) {
          const data = await res.json();
          const incoming: Track[] = (data.tracks || []).map((t: Track) => ({
            ...t,
            artwork: normalizeArtworkUrl(t.artwork, t.sourceId),
          }));
          const np = data.nextPage || '';
          setNextPage(np);
          if (!append && !pageToken && incoming.length > 0) {
            ytmCatalogMemCache.set(memKey, { tracks: incoming, nextPage: np, ts: Date.now() });
            window.setTimeout(() => {
              void prewarmTrackResolve(incoming[0]);
            }, 300);
          }
          setTracks((prev) => {
            if (!append) return incoming;
            const seen = new Set(prev.map((x) => x.id));
            const merged = [...prev];
            for (const item of incoming) {
              if (!seen.has(item.id)) {
                seen.add(item.id);
                merged.push(item);
              }
            }
            return merged;
          });
        }
      } catch {
        // ignore
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    []
  );

  // Initial load or category switch
  useEffect(() => {
    if (externalArtistQuery && externalArtistQuery.trim()) {
      const aq = externalArtistQuery.trim();
      setActiveCatId('');
      setQueryInput(aq);
      setActiveQuery(aq);
      setActiveHeading(`Все песни: ${aq}`);
      setSuggestions([]);
      fetchCatalog(aq, 'music_songs', '', false);
      if (onClearExternalArtist) onClearExternalArtist();
      return;
    }
    fetchCatalog(activeQuery, ytFilter, '', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalArtistQuery]);

  // Autocomplete suggestions as user types
  const handleInputChange = (val: string) => {
    setQueryInput(val);
    if (suggestTimerRef.current) {
      window.clearTimeout(suggestTimerRef.current);
    }
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      return;
    }
    suggestTimerRef.current = window.setTimeout(async () => {
      try {
        const r = await fetch(`/api/ytmusic/suggest?q=${encodeURIComponent(trimmed)}`);
        if (r.ok) {
          const d = await r.json();
          setSuggestions((d.suggestions || []).slice(0, 7));
        }
      } catch {
        // ignore
      }
    }, 220);
  };

  const runCustomSearch = (q: string, nextFilter = ytFilter) => {
    const clean = q.trim();
    if (!clean) return;
    setActiveCatId('');
    setQueryInput(clean);
    setActiveQuery(clean);
    setActiveHeading(`YT Music: «${clean}»`);
    setSuggestions([]);
    fetchCatalog(clean, nextFilter, '', false);
  };

  const selectCategory = (cat: YTMusicCategory) => {
    setActiveCatId(cat.id);
    setQueryInput('');
    setSuggestions([]);
    setYtFilter(cat.filter);
    setActiveQuery(cat.query);
    setActiveHeading(cat.label);
    fetchCatalog(cat.query, cat.filter, '', false);
  };

  const toggleFilterMode = (mode: 'music_songs' | 'music_videos') => {
    setYtFilter(mode);
    fetchCatalog(activeQuery, mode, '', false);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-10">
      {/* Minimalist Frosted YT Music Search Header */}
      <div className="rounded-3xl iz-card-glass p-5 sm:p-7 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <YTMusicIcon className="w-5 h-5 opacity-90" />
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
              Каталог YT Music
            </h1>
          </div>

          {/* Studio Songs vs Videos/Remixes/Covers Switch */}
          <div className="flex items-center iz-glass-pill p-1 rounded-full">
            <button
              onClick={() => toggleFilterMode('music_songs')}
              className={`px-3 py-1 rounded-full text-xs font-medium transition cursor-pointer ${
                ytFilter === 'music_songs'
                  ? 'bg-white/15 text-white'
                  : 'text-white/50 hover:text-white/85'
              }`}
            >
              Песни
            </button>
            <button
              onClick={() => toggleFilterMode('music_videos')}
              className={`px-3 py-1 rounded-full text-xs font-medium transition cursor-pointer ${
                ytFilter === 'music_videos'
                  ? 'bg-white/15 text-white'
                  : 'text-white/50 hover:text-white/85'
              }`}
            >
              Ремиксы · Live · Редкие
            </button>
          </div>
        </div>

        {/* Dedicated YT Music Search Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runCustomSearch(queryInput);
          }}
          className="relative flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-white/40 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => handleInputChange(e.target.value)}
              placeholder="Песня, исполнитель, альбом, ремикс или OST..."
              className="w-full pl-10 pr-9 py-2.5 rounded-full iz-glass-input focus:outline-none text-sm text-white placeholder:text-white/35"
            />
            {queryInput && (
              <button
                type="button"
                onClick={() => {
                  setQueryInput('');
                  setSuggestions([]);
                }}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 rounded-full bg-white/90 hover:bg-white text-slate-950 font-semibold text-xs sm:text-sm transition cursor-pointer shrink-0"
          >
            Найти
          </button>
        </form>

        {/* Live Autocomplete Suggestions */}
        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {suggestions.map((sug) => (
              <button
                key={sug}
                type="button"
                onClick={() => runCustomSearch(sug)}
                className="px-3 py-1 rounded-full iz-glass-pill hover:bg-white/[0.1] text-xs text-white/75 hover:text-white transition cursor-pointer"
              >
                {sug}
              </button>
            ))}
          </div>
        )}

        {/* Minimalist Scrollable Genre / Mood / Chart Chips */}
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {YTM_CATEGORIES.map((cat) => {
            const active = activeCatId === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => selectCategory(cat)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                  active
                    ? 'bg-white/[0.14] border-white/25 text-white'
                    : 'bg-white/[0.03] border-white/[0.06] text-white/55 hover:bg-white/[0.08] hover:text-white/90'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Results Header & Bulk Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-base sm:text-lg font-semibold text-white/95 truncate">{activeHeading}</h2>
          {tracks.length > 0 && (
            <span className="text-xs font-mono-num text-white/40 shrink-0">{tracks.length}</span>
          )}
        </div>

        {tracks.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onPlayTrack(tracks[0], tracks)}
              className="px-4 py-1.5 rounded-full bg-white/90 hover:bg-white text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-slate-950" />
              <span>Слушать</span>
            </button>

            <button
              onClick={() => onShufflePlay(tracks)}
              className="px-3.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/85 font-medium text-xs flex items-center gap-1.5 transition cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>Перемешать</span>
            </button>

            <button
              disabled={savingPlaylist}
              onClick={async () => {
                setSavingPlaylist(true);
                try {
                  await onSaveAsPlaylist(activeHeading, tracks);
                } finally {
                  setSavingPlaylist(false);
                }
              }}
              className="px-3.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/80 font-medium text-xs flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Сохранить</span>
            </button>
          </div>
        )}
      </div>

      {/* Track List + Infinite Pagination */}
      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-white/45">
          <Loader2 className="w-5 h-5 text-white/70 animate-spin" />
          <span className="text-xs">Загрузка из YT Music...</span>
        </div>
      ) : tracks.length === 0 ? (
        <div className="py-14 text-center text-white/45 text-sm">
          Ничего не найдено — попробуйте режим «Ремиксы · Live · Редкие»
        </div>
      ) : (
        <div className="space-y-4">
          <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
            {tracks.map((tr, idx) => (
              <TrackRow
                key={`${tr.id}-${idx}`}
                track={tr}
                index={idx}
                isActive={currentTrack?.id === tr.id}
                isPlaying={isPlaying}
                isLoading={isLoading}
                isLiked={likedIds.has(tr.id)}
                playlists={playlists}
                onPlay={() => onPlayTrack(tr, tracks)}
                onToggleLike={onToggleLike}
                onAddToQueue={onAddToQueue}
                onAddToPlaylist={onAddToPlaylist}
                onSelectArtist={(artist) => runCustomSearch(artist, 'music_songs')}
              />
            ))}
          </div>

          {nextPage && (
            <div className="flex justify-center pt-2">
              <button
                onClick={() => fetchCatalog(activeQuery, ytFilter, nextPage, true)}
                disabled={loadingMore}
                className="px-5 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-xs font-medium text-white/85 flex items-center gap-2 transition cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-white/70" />
                    <span>Загрузка...</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5 text-white/60" />
                    <span>Показать ещё</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
