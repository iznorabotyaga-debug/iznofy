import React, { useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  Heart,
  ListPlus,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import { formatTime, Playlist, SOURCE_META, Track } from '../types';
import { downloadTrackToOfflineCache, removeOfflineSong } from '../audio/offlineCacheDb';
import { cancelHoverPrewarm, normalizeArtworkUrl, scheduleHoverPrewarm } from '../audio/turboPrewarm';
import { SourceIcon } from './PlatformIcons';

interface TrackRowProps {
  track: Track;
  index?: number;
  isActive: boolean;
  isPlaying: boolean;
  isLoading: boolean;
  isLiked: boolean;
  isOfflineCached?: boolean;
  playlists: Playlist[];
  removeLabel?: string;
  onPlay: () => void;
  onToggleLike: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onRemoveFromPlaylist?: (trackId: string) => void;
  onEditTrack?: (track: Track) => void;
  onSelectArtist?: (artist: string) => void;
}

export const TrackRow: React.FC<TrackRowProps> = ({
  track,
  index,
  isActive,
  isPlaying,
  isLoading,
  isLiked,
  isOfflineCached = false,
  playlists,
  removeLabel,
  onPlay,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onEditTrack,
  onSelectArtist,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [imgFallbackUsed, setImgFallbackUsed] = useState(false);
  const [downloadingOffline, setDownloadingOffline] = useState(false);
  const resolvedArtwork = normalizeArtworkUrl(
    track.artwork,
    track.source === 'ytmusic' ? track.sourceId : undefined
  );

  const handleToggleOffline = async () => {
    if (track.source === 'local' || downloadingOffline) return;
    if (isOfflineCached) {
      await removeOfflineSong(track);
      return;
    }
    setDownloadingOffline(true);
    try {
      await downloadTrackToOfflineCache(track);
    } finally {
      setDownloadingOffline(false);
    }
  };

  return (
    <div
      onClick={onPlay}
      onMouseEnter={() => scheduleHoverPrewarm(track)}
      onMouseLeave={cancelHoverPrewarm}
      className={`group relative flex items-center gap-3.5 px-3 py-2 rounded-2xl transition-all duration-200 cursor-pointer select-none ${
        isActive
          ? 'bg-white/[0.08] border border-white/[0.12] backdrop-blur-md'
          : 'hover:bg-white/[0.04] border border-transparent'
      }`}
    >
      {/* Index or Minimalist Equalizer */}
      <div className="w-5 flex items-center justify-center shrink-0">
        {isActive ? (
          isLoading ? (
            <Loader2 className="w-3.5 h-3.5 text-emerald-300 animate-spin" />
          ) : isPlaying ? (
            <div className="flex items-end gap-[2px] h-3 w-3">
              <span className="w-[2.5px] bg-emerald-300 rounded-full eq-bar-1" />
              <span className="w-[2.5px] bg-white/90 rounded-full eq-bar-2" />
              <span className="w-[2.5px] bg-teal-300 rounded-full eq-bar-3" />
            </div>
          ) : (
            <Play className="w-3.5 h-3.5 text-emerald-300 fill-emerald-300" />
          )
        ) : (
          <>
            <span className="text-[11px] font-mono-num text-white/35 group-hover:hidden">
              {index !== undefined ? index + 1 : '•'}
            </span>
            <Play className="w-3.5 h-3.5 text-white/90 fill-white/90 hidden group-hover:block" />
          </>
        )}
      </div>

      {/* Cover Art */}
      <div className="relative w-10 h-10 rounded-xl overflow-hidden bg-white/[0.05] shrink-0 border border-white/[0.08]">
        {resolvedArtwork ? (
          <img
            src={resolvedArtwork}
            alt={track.title}
            loading="lazy"
            decoding="async"
            onError={(e) => {
              if (!imgFallbackUsed && track.sourceId && /^[a-zA-Z0-9_-]{11}$/.test(track.sourceId)) {
                setImgFallbackUsed(true);
                e.currentTarget.src = `https://inv.nadeko.net/vi/${track.sourceId}/hqdefault.jpg`;
              }
            }}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full bg-white/[0.06]" />
        )}
      </div>

      {/* Title & Artist */}
      <div className="min-w-0 flex-1">
        <div
          className={`text-[13.5px] font-medium truncate transition-colors ${
            isActive ? 'text-emerald-300' : 'text-white/92 group-hover:text-white'
          }`}
        >
          {track.title}
        </div>
        <div className="text-xs text-white/45 truncate mt-0.5 flex items-center gap-2">
          {onSelectArtist ? (
            <span
              onClick={(e) => {
                e.stopPropagation();
                onSelectArtist(track.artist);
              }}
              title={`Все песни «${track.artist}» в YT Music`}
              className="hover:text-white/90 transition-colors cursor-pointer truncate"
            >
              {track.artist}
            </span>
          ) : (
            <span className="truncate">{track.artist}</span>
          )}
          {track.vibeReason && (
            <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-400/[0.09] text-emerald-200/85 border border-emerald-300/20 shrink-0">
              {track.vibeReason}
            </span>
          )}
        </div>
      </div>

      {/* Subtle Minimalist Source Indicator */}
      <div
        className="hidden sm:flex items-center gap-1.5 shrink-0 opacity-50 group-hover:opacity-90 transition-opacity"
        title={SOURCE_META[track.source]?.label || 'Аудио'}
      >
        {track.fileFormat && (
          <span className="px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.08] text-[9px] font-mono-num text-white/70">
            {track.fileFormat}
          </span>
        )}
        <SourceIcon source={track.source} className="w-3.5 h-3.5" />
      </div>

      {/* Duration */}
      <div className="text-[11px] font-mono-num text-white/40 w-10 text-right shrink-0">
        {track.duration ? formatTime(track.duration) : '—:—'}
      </div>

      {/* Quiet Actions */}
      <div
        className="flex items-center gap-0.5 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        {track.source !== 'local' && (
          <button
            onClick={handleToggleOffline}
            title={
              isOfflineCached
                ? 'Сохранено офлайн (нажмите, чтобы удалить из кэша)'
                : 'Скачать для прослушивания без интернета'
            }
            className={`p-1.5 rounded-xl transition-all cursor-pointer ${
              downloadingOffline
                ? 'text-emerald-300 opacity-100'
                : isOfflineCached
                  ? 'text-emerald-300/90 opacity-100 hover:bg-white/[0.08]'
                  : 'text-white/35 sm:opacity-0 sm:group-hover:opacity-100 hover:text-white hover:bg-white/[0.08]'
            }`}
          >
            {downloadingOffline ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : isOfflineCached ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        <button
          onClick={() => onToggleLike(track)}
          title={isLiked ? 'Убрать из избранного' : 'В избранное'}
          className={`p-1.5 rounded-xl transition-all cursor-pointer ${
            isLiked
              ? 'text-emerald-300 opacity-100 hover:bg-white/[0.08]'
              : 'text-white/40 sm:opacity-0 sm:group-hover:opacity-100 hover:text-white hover:bg-white/[0.08]'
          }`}
        >
          <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-emerald-300' : ''}`} />
        </button>

        <button
          onClick={() => onAddToQueue(track)}
          title="В очередь"
          className="p-1.5 rounded-xl text-white/40 opacity-0 group-hover:opacity-100 hover:text-white hover:bg-white/[0.08] transition-all hidden md:inline-flex cursor-pointer"
        >
          <ListPlus className="w-3.5 h-3.5" />
        </button>

        <div className="relative">
          <button
            onClick={() => setMenuOpen((v) => !v)}
            title="Ещё"
            className="p-1.5 rounded-xl text-white/40 sm:opacity-0 sm:group-hover:opacity-100 hover:text-white hover:bg-white/[0.08] transition-all cursor-pointer"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 bottom-full mb-1.5 w-52 rounded-2xl iz-glass-popover py-1.5 z-50 text-xs">
                <button
                  onClick={() => {
                    onAddToQueue(track);
                    setMenuOpen(false);
                  }}
                  className="w-full px-3.5 py-2 text-left text-white/85 hover:bg-white/[0.08] flex items-center gap-2.5 transition cursor-pointer"
                >
                  <ListPlus className="w-3.5 h-3.5 text-white/60" />
                  <span>Добавить в очередь</span>
                </button>

                {track.source !== 'local' && (
                  <button
                    onClick={() => {
                      handleToggleOffline();
                      setMenuOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-white/85 hover:bg-white/[0.08] flex items-center gap-2.5 transition cursor-pointer"
                  >
                    {isOfflineCached ? (
                      <>
                        <Trash2 className="w-3.5 h-3.5 text-amber-300/80" />
                        <span>Удалить из офлайн-кэша</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 text-emerald-300/80" />
                        <span>Скачать офлайн</span>
                      </>
                    )}
                  </button>
                )}

                {onEditTrack && (
                  <button
                    onClick={() => {
                      onEditTrack(track);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-white/85 hover:bg-white/[0.08] flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-emerald-300/80" />
                    <span>Изменить теги</span>
                  </button>
                )}

                {playlists.length > 0 && (
                  <div className="border-t border-white/[0.07] my-1 pt-1">
                    <div className="px-3.5 py-1 text-[10px] uppercase tracking-wider text-white/35 font-medium">
                      В плейлист
                    </div>
                    <div className="max-h-36 overflow-y-auto">
                      {playlists.map((pl) => (
                        <button
                          key={pl.id}
                          onClick={() => {
                            onAddToPlaylist(pl.id, track);
                            setMenuOpen(false);
                          }}
                          className="w-full px-3.5 py-1.5 text-left text-white/75 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 truncate transition cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-emerald-300/80 shrink-0" />
                          <span className="truncate">{pl.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {onRemoveFromPlaylist && (
                  <div className="border-t border-white/[0.07] mt-1 pt-1">
                    <button
                      onClick={() => {
                        onRemoveFromPlaylist(track.id);
                        setMenuOpen(false);
                      }}
                      className="w-full px-3.5 py-2 text-left text-rose-300 hover:bg-rose-500/15 flex items-center gap-2.5 transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{removeLabel || 'Убрать из плейлиста'}</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
