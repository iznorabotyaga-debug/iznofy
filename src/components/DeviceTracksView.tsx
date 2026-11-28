import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  FolderOpen,
  HardDrive,
  Loader2,
  Music2,
  Play,
  Plus,
  Search,
  Shuffle,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatBytes, Playlist, Track } from '../types';
import { LocalDeviceIcon } from './PlatformIcons';
import { TrackRow } from './TrackRow';

interface DeviceTracksViewProps {
  tracks: Track[];
  importing: boolean;
  importProgress: { done: number; total: number } | null;
  currentTrack: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  likedIds: Set<string>;
  playlists: Playlist[];
  onImportFiles: (files: FileList | File[]) => Promise<void>;
  onPlayTrack: (track: Track, queue: Track[]) => void;
  onShufflePlay: (queue: Track[]) => void;
  onToggleLike: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onDeleteLocalTrack: (trackId: string) => Promise<void>;
  onClearAllLocalTracks: () => Promise<void>;
  onUpdateLocalTrack: (trackId: string, patch: { title: string; artist: string; album?: string }) => Promise<void>;
  onSelectArtist?: (artist: string) => void;
}

type SortKey = 'recent' | 'title' | 'artist';

export const DeviceTracksView: React.FC<DeviceTracksViewProps> = ({
  tracks,
  importing,
  importProgress,
  currentTrack,
  isPlaying,
  isLoading,
  likedIds,
  playlists,
  onImportFiles,
  onPlayTrack,
  onShufflePlay,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onDeleteLocalTrack,
  onClearAllLocalTracks,
  onUpdateLocalTrack,
  onSelectArtist,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [filterQuery, setFilterQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('recent');
  const [dragOver, setDragOver] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [editAlbum, setEditAlbum] = useState('');

  const isAndroid = useMemo(() => /Android/i.test(navigator.userAgent), []);

  const totalBytes = useMemo(
    () => tracks.reduce((acc, t) => acc + (t.fileSize || 0), 0),
    [tracks]
  );

  const filteredTracks = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    const list = q
      ? tracks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            (t.album || '').toLowerCase().includes(q) ||
            (t.fileFormat || '').toLowerCase().includes(q)
        )
      : [...tracks];

    if (sortBy === 'title') {
      list.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    } else if (sortBy === 'artist') {
      list.sort((a, b) => a.artist.localeCompare(b.artist, 'ru'));
    } else {
      list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    }
    return list;
  }, [tracks, filterQuery, sortBy]);

  const openEditModal = (tr: Track) => {
    setEditingTrack(tr);
    setEditTitle(tr.title);
    setEditArtist(tr.artist);
    setEditAlbum(tr.album || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTrack) return;
    await onUpdateLocalTrack(editingTrack.id, {
      title: editTitle,
      artist: editArtist,
      album: editAlbum,
    });
    setEditingTrack(null);
  };

  const handleDropZone = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      await onImportFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      {/* Hidden File & Folder Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus,.webm,.wma,.alac,.aiff,.lrc,.txt"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />
      {!isAndroid && (
        <input
          ref={(el) => {
            folderInputRef.current = el;
            if (el) {
              el.setAttribute('webkitdirectory', '');
              el.setAttribute('directory', '');
            }
          }}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onImportFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />
      )}

      {/* Edit Track Metadata Modal */}
      {editingTrack && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-sm rounded-3xl iz-glass-popover p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Изменить данные трека</h3>
              <button
                type="button"
                onClick={() => setEditingTrack(null)}
                className="p-1.5 rounded-full text-white/45 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] text-white/45 mb-1 px-1">Название песни</label>
                <input
                  type="text"
                  autoFocus
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  placeholder="Название трека"
                  className="w-full iz-glass-input rounded-2xl px-3.5 py-2 text-sm text-white placeholder:text-white/35 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] text-white/45 mb-1 px-1">Исполнитель</label>
                <input
                  type="text"
                  value={editArtist}
                  onChange={(e) => setEditArtist(e.target.value)}
                  placeholder="Имя артиста (помогает найти караоке-текст)"
                  className="w-full iz-glass-input rounded-2xl px-3.5 py-2 text-sm text-white placeholder:text-white/35 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] text-white/45 mb-1 px-1">Альбом (необязательно)</label>
                <input
                  type="text"
                  value={editAlbum}
                  onChange={(e) => setEditAlbum(e.target.value)}
                  placeholder="Альбом"
                  className="w-full iz-glass-input rounded-2xl px-3.5 py-2 text-sm text-white placeholder:text-white/35 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingTrack(null)}
                className="px-4 py-2 rounded-full iz-glass-pill text-white/70 hover:text-white text-xs font-medium cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Сохранить</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Minimalist Frosted Header Card */}
      <div className="rounded-3xl iz-card-glass p-6 sm:p-7 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-start gap-4">
          <div className="w-14 h-14 rounded-2xl iz-glass-pill flex items-center justify-center shrink-0">
            <LocalDeviceIcon className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold text-white">Треки на устройстве</h1>
              {tracks.length > 0 && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono-num iz-glass-pill text-emerald-200">
                  {tracks.length} {tracks.length === 1 ? 'трек' : tracks.length < 5 ? 'трека' : 'треков'}
                  {totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ''}
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-white/50 max-w-xl leading-relaxed">
              Загружайте любые свои аудиофайлы, редкие ремиксы, демки или целые папки с музыкой — они сохраняются в памяти устройства, играют мгновенно без интернета и работают с эквалайзером и караоке.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="px-4 py-2.5 rounded-full bg-white hover:bg-white/90 text-slate-950 font-semibold text-xs sm:text-sm flex items-center gap-2 shadow-lg transition cursor-pointer disabled:opacity-50"
          >
            {importing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            <span>Добавить файлы</span>
          </button>

          {!isAndroid && (
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              disabled={importing}
              className="px-4 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/85 font-medium text-xs sm:text-sm flex items-center gap-2 transition cursor-pointer disabled:opacity-50"
            >
              <FolderOpen className="w-4 h-4 text-emerald-300/85" />
              <span>Папка</span>
            </button>
          )}

          {tracks.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => onPlayTrack(filteredTracks[0] || tracks[0], filteredTracks.length ? filteredTracks : tracks)}
                className="px-4 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/90 font-medium text-xs sm:text-sm flex items-center gap-1.5 transition cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-white" />
                <span>Врубить</span>
              </button>

              <button
                type="button"
                onClick={() => onShufflePlay(filteredTracks.length ? filteredTracks : tracks)}
                title="Перемешать локальные треки"
                className="p-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/75 hover:text-white transition cursor-pointer"
              >
                <Shuffle className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Live Import Progress Banner */}
      {importing && importProgress && (
        <div className="rounded-2xl iz-card-glass px-4 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs text-white/85">
            <Loader2 className="w-4 h-4 text-emerald-300 animate-spin shrink-0" />
            <span>
              Обработка файлов и обложек ID3: {importProgress.done} из {importProgress.total}...
            </span>
          </div>
          <div className="w-32 h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-emerald-300 transition-all"
              style={{
                width: `${Math.min(100, Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Drag & Drop Zone (Spacious when empty, Sleek strip when populated) */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDropZone}
        onClick={() => fileInputRef.current?.click()}
        className={`rounded-3xl border border-dashed transition-all cursor-pointer ${
          dragOver
            ? 'border-emerald-300/70 bg-emerald-400/[0.09] scale-[1.005]'
            : 'border-white/[0.14] bg-white/[0.02] hover:bg-white/[0.045] hover:border-white/[0.24]'
        } ${tracks.length === 0 ? 'py-16 px-6 text-center' : 'px-5 py-3.5 flex items-center justify-between gap-4'}`}
      >
        {tracks.length === 0 ? (
          <div className="max-w-md mx-auto flex flex-col items-center gap-3">
            <div className="w-14 h-14 rounded-2xl iz-glass-pill flex items-center justify-center text-emerald-300">
              <Upload className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <div className="text-base font-semibold text-white">
                Перетащите сюда песни или нажмите для выбора
              </div>
              <p className="text-xs text-white/45 leading-relaxed">
                Поддерживаются MP3, FLAC, WAV, M4A, AAC, OGG, OPUS, а также файлы синхронного текста .LRC с тем же именем
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5 pt-2">
              {['MP3 · ID3v2', 'FLAC · Lossless', 'WAV · PCM', 'M4A / AAC', 'OGG / OPUS', '.LRC Караоке'].map(
                (fmt) => (
                  <span
                    key={fmt}
                    className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-white/[0.04] border border-white/[0.07] text-white/55"
                  >
                    {fmt}
                  </span>
                )
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl iz-glass-pill flex items-center justify-center text-emerald-300 shrink-0">
                <Upload className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-white/85 truncate">
                  Перетащите ещё аудиофайлы или .LRC текст сюда, либо нажмите для добавления
                </div>
                <div className="text-[11px] text-white/40 truncate">
                  Автоматическое чтение русских и английских ID3-тегов и встроенных обложек
                </div>
              </div>
            </div>
            <span className="hidden sm:inline-flex px-3 py-1 rounded-full iz-glass-pill text-[11px] font-medium text-white/75 shrink-0">
              Выбрать файлы
            </span>
          </>
        )}
      </div>

      {/* Filter, Sort & Track List */}
      {tracks.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="Фильтр по названию, артисту или формату..."
                className="w-full iz-glass-input rounded-full pl-9 pr-4 py-1.5 text-xs text-white placeholder:text-white/35 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'recent', label: 'Недавние' },
                  { id: 'title', label: 'По названию' },
                  { id: 'artist', label: 'По артисту' },
                ] as { id: SortKey; label: string }[]
              ).map((s) => (
                <button
                  key={s.id}
                  onClick={() => setSortBy(s.id)}
                  className={`px-3 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                    sortBy === s.id
                      ? 'bg-white/[0.14] border-white/25 text-white'
                      : 'bg-white/[0.03] border-white/[0.06] text-white/50 hover:text-white'
                  }`}
                >
                  {s.label}
                </button>
              ))}

              {confirmClear ? (
                <div className="flex items-center gap-1 pl-1">
                  <button
                    onClick={async () => {
                      await onClearAllLocalTracks();
                      setConfirmClear(false);
                    }}
                    className="px-3 py-1 rounded-full bg-rose-500/25 border border-rose-400/40 text-rose-200 text-[11px] font-semibold cursor-pointer"
                  >
                    Удалить все ({tracks.length})?
                  </button>
                  <button
                    onClick={() => setConfirmClear(false)}
                    className="p-1 text-white/45 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmClear(true)}
                  title="Очистить все локальные треки"
                  className="p-1.5 rounded-full iz-glass-pill text-white/45 hover:text-rose-300 transition cursor-pointer ml-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {filteredTracks.length === 0 ? (
            <div className="py-12 text-center text-white/40 text-xs flex flex-col items-center gap-2">
              <Music2 className="w-5 h-5 text-white/30" />
              <span>По запросу «{filterQuery}» среди файлов на устройстве ничего не найдено</span>
            </div>
          ) : (
            <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
              {filteredTracks.map((tr, i) => (
                <TrackRow
                  key={tr.id}
                  track={tr}
                  index={i}
                  isActive={currentTrack?.id === tr.id}
                  isPlaying={isPlaying}
                  isLoading={isLoading}
                  isLiked={likedIds.has(tr.id)}
                  playlists={playlists}
                  removeLabel="Удалить с устройства"
                  onPlay={() => onPlayTrack(tr, filteredTracks)}
                  onToggleLike={onToggleLike}
                  onAddToQueue={onAddToQueue}
                  onAddToPlaylist={onAddToPlaylist}
                  onRemoveFromPlaylist={(tid) => onDeleteLocalTrack(tid)}
                  onEditTrack={openEditModal}
                  onSelectArtist={tr.artist !== 'На устройстве' ? onSelectArtist : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
