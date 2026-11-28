import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  ChevronDown,
  CloudOff,
  Compass,
  Disc3,
  Download,
  Flame,
  FolderHeart,
  HardDrive,
  Heart,
  History,
  Loader2,
  Moon,
  PanelRight,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Share2,
  Shuffle,
  Sparkles,
  Trash2,
  Upload,
  UserCircle2,
  Wind,
  X,
} from 'lucide-react';
import {
  AccountVault,
  ProfileAccent,
  SavedAccountSession,
  SavedFriend,
  applyBackendLibrary,
  clearActiveSessionFlag,
  forcePullVaultFromCloud,
  getActiveSavedSession,
  getSavedSessions,
  loadGuestLibrarySnapshot,
  loadLocalVaultCache,
  loginAccount,
  publishSharedPlaylist,
  pullAndMergeFromCloud,
  pushVaultToCloud,
  registerAccount,
  removeSavedSession,
  saveGuestLibrarySnapshot,
  saveLocalVaultCache,
} from './auth/accountManager';
import {
  clearAllLocalTracks,
  deleteLocalTrack,
  importAudioFiles,
  listLocalTracks,
  updateLocalTrackMeta,
} from './audio/localTracksDb';
import {
  downloadTrackToOfflineCache,
  getAllOfflineSongs,
  getOfflineCacheStats,
  getOfflineSong,
  makeTrackSig,
} from './audio/offlineCacheDb';
import { useAudioEngine } from './audio/useAudioEngine';
import { AccountHubView, UserAvatar } from './components/AccountHubView';
import { AudiobooksView } from './components/AudiobooksView';
import { DeviceTracksView } from './components/DeviceTracksView';
import { OfflineCacheView } from './components/OfflineCacheView';
import {
  AudiusIcon,
  LocalDeviceIcon,
  PlatformBadge,
  PlatformIcon,
  SoundCloudIcon,
  YTMusicIcon,
} from './components/PlatformIcons';
import { PlayerBar } from './components/PlayerBar';
import { RightDrawer } from './components/RightDrawer';
import { TrackRow } from './components/TrackRow';
import { TransferStudio } from './components/TransferStudio';
import { VibeWaveView } from './components/VibeWaveView';
import { YTMusicExplorer } from './components/YTMusicExplorer';
import {
  AppUpdateInfo,
  AudioSource,
  HomeData,
  Playlist,
  Track,
  VibeCharacter,
  VibeEnergy,
  formatBytes,
} from './types';

type ViewMode =
  | 'home'
  | 'vibe'
  | 'audiobooks'
  | 'ytmusic_all'
  | 'local'
  | 'offline'
  | 'search'
  | 'transfer'
  | 'library'
  | 'liked'
  | 'playlist'
  | 'account';

interface ToastItem {
  id: number;
  msg: string;
  type: 'info' | 'success' | 'warn';
}

const SEARCH_CHIPS = [
  'Vanant — Сверхъестественное',
  'Кино',
  'Три дня дождя',
  'Miyagi & Эндшпиль',
  'Молчат Дома',
  'The Weeknd',
  'Phonk Drift',
  'Баста',
];

export const App: React.FC = () => {
  const [view, setView] = useState<ViewMode>('home');
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'lyrics' | 'stream' | 'queue' | 'eq'>('lyrics');

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((msg: string, type: 'info' | 'success' | 'warn' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-2), { id, msg, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const engine = useAudioEngine(pushToast);

  // Data States
  const [homeData, setHomeData] = useState<HomeData | null>(null);
  const [homeLoading, setHomeLoading] = useState(true);

  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [likedTracks, setLikedTracks] = useState<Track[]>([]);
  const [historyTracks, setHistoryTracks] = useState<Track[]>([]);

  // Offline Cache Tracking
  const [offlineIds, setOfflineIds] = useState<Set<string>>(() => new Set());
  const [offlineSigs, setOfflineSigs] = useState<Set<string>>(() => new Set());
  const [offlineCount, setOfflineCount] = useState(0);
  const [batchOfflineDownloading, setBatchOfflineDownloading] = useState(false);

  // App Updates (GitHub Releases: iznorabotyaga-debug/iznofy)
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);

  const checkAppUpdate = useCallback(
    async (force = false) => {
      if (checkingUpdate) return;
      setCheckingUpdate(true);
      try {
        const r = await fetch(`/api/app/update?force=${force ? 1 : 0}`);
        if (r.ok) {
          const data: AppUpdateInfo = await r.json();
          setUpdateInfo(data);
          if (force) {
            if (data.hasUpdate) {
              setUpdateBannerDismissed(false);
              pushToast(`Доступно обновление IZNOFY v${data.latestVersion}`, 'success');
            } else if (data.checkedOk) {
              pushToast(`У вас актуальная версия v${data.currentVersion}`, 'info');
            } else {
              pushToast('Не удалось проверить GitHub (нет связи)', 'warn');
            }
          }
        }
      } catch {
        if (force) pushToast('Ошибка проверки обновлений', 'warn');
      } finally {
        setCheckingUpdate(false);
      }
    },
    [checkingUpdate, pushToast]
  );

  const handleInstallWindowsUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    pushToast('Скачиваем установщик с GitHub...', 'info');
    try {
      const r = await fetch('/api/app/update/install', { method: 'POST' });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.ok) {
        pushToast('Установщик запущен — следуйте шагам обновления', 'success');
      } else {
        pushToast(data.detail || 'Не удалось автозапустить — скачайте .EXE вручную', 'warn');
      }
    } catch {
      pushToast('Не удалось скачать установщик с GitHub', 'warn');
    } finally {
      setInstallingUpdate(false);
    }
  }, [installingUpdate, pushToast]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      checkAppUpdate(false);
    }, 3200);
    return () => window.clearTimeout(t);
  }, []);

  const refreshOfflineStats = useCallback(async () => {
    const st = await getOfflineCacheStats();
    setOfflineIds(st.ids);
    setOfflineSigs(st.sigs);
    setOfflineCount(st.count);
  }, []);

  useEffect(() => {
    refreshOfflineStats();
    const onChanged = () => {
      refreshOfflineStats();
    };
    window.addEventListener('iznofy-offline-cache-changed', onChanged);
    return () => window.removeEventListener('iznofy-offline-cache-changed', onChanged);
  }, [refreshOfflineStats]);

  // Auto-download "40in - Аниме в моей крови" on update into Offline Cache once
  useEffect(() => {
    const FLAG_KEY = 'iznofy_auto_dl_anime_blood_740_v1';
    try {
      if (localStorage.getItem(FLAG_KEY) === '1') return;
    } catch {
      // ignore
    }
    const targetTrack: Track = {
      id: 'ytmusic:BDMSq7Oi9pA',
      source: 'ytmusic',
      sourceId: 'BDMSq7Oi9pA',
      title: 'Аниме в моей крови',
      artist: '40in',
      album: '',
      duration: 166,
      artwork: 'https://i.ytimg.com/vi/BDMSq7Oi9pA/hqdefault.jpg',
      kind: 'track',
    };
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (cancelled) return;
      try {
        const existing = await getOfflineSong(targetTrack);
        if (existing && existing.blob && existing.blob.size > 4096) {
          try {
            localStorage.setItem(FLAG_KEY, '1');
          } catch {
            // ignore
          }
          return;
        }
        if (!navigator.onLine) return;
        const ok = await downloadTrackToOfflineCache(targetTrack, ['ytmusic', 'soundcloud', 'audius']);
        if (ok && !cancelled) {
          try {
            localStorage.setItem(FLAG_KEY, '1');
          } catch {
            // ignore
          }
          refreshOfflineStats();
          pushToast('Трек «40in — Аниме в моей крови» скачан в офлайн-кэш', 'success');
        }
      } catch {
        // retry on next launch
      }
    }, 2200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pushToast, refreshOfflineStats]);

  const isTrackOffline = useCallback(
    (tr: Track) =>
      offlineIds.has(tr.id) || offlineSigs.has(makeTrackSig(tr.artist, tr.title)),
    [offlineIds, offlineSigs]
  );

  const handleDownloadTracksOffline = useCallback(
    async (tracksToSave: Track[], label: string) => {
      if (batchOfflineDownloading) return;
      const onlineOnes = tracksToSave.filter((t) => t.source !== 'local' && !isTrackOffline(t));
      if (onlineOnes.length === 0) {
        pushToast(`Все треки «${label}» уже сохранены офлайн`, 'info');
        return;
      }
      if (!navigator.onLine) {
        pushToast('Нет интернета для скачивания треков', 'warn');
        return;
      }
      setBatchOfflineDownloading(true);
      pushToast(`Начинаем загрузку офлайн (${onlineOnes.length} треков)...`, 'info');
      let ok = 0;
      try {
        for (const t of onlineOnes) {
          if (await downloadTrackToOfflineCache(t, engine.fallbackOrder)) ok++;
        }
        pushToast(`Сохранено офлайн: ${ok} из ${onlineOnes.length} («${label}»)`, 'success');
      } finally {
        setBatchOfflineDownloading(false);
      }
    },
    [batchOfflineDownloading, engine.fallbackOrder, isTrackOffline, pushToast]
  );

  // Local Device Tracks States ("Треки на устройстве")
  const [localTracks, setLocalTracks] = useState<Track[]>([]);
  const [localImporting, setLocalImporting] = useState(false);
  const [localImportProgress, setLocalImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [globalDragOver, setGlobalDragOver] = useState(false);

  const refreshLocalTracks = useCallback(async () => {
    const list = await listLocalTracks();
    setLocalTracks(list);
    return list;
  }, []);

  const handleImportDeviceFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!files || files.length === 0) return;
      setLocalImporting(true);
      setLocalImportProgress({ done: 0, total: files.length });
      try {
        const { added, lyricsPaired } = await importAudioFiles(files, (done, total) => {
          setLocalImportProgress({ done, total });
        });
        const updatedList = await refreshLocalTracks();
        if (added.length === 0) {
          pushToast('Подходящие аудиофайлы не найдены', 'warn');
          return;
        }
        const lyrNote = lyricsPaired > 0 ? ` (+${lyricsPaired} LRC)` : '';
        pushToast(
          `Добавлено на устройство: ${added.length} ${
            added.length === 1 ? 'трек' : added.length < 5 ? 'трека' : 'треков'
          }${lyrNote}`,
          'success'
        );
        setView('local');
        if (!engine.currentTrack && added.length > 0) {
          engine.playTrack(added[0], updatedList.length ? updatedList : added);
        }
      } catch {
        pushToast('Не удалось добавить файлы', 'warn');
      } finally {
        setLocalImporting(false);
        setLocalImportProgress(null);
      }
    },
    [engine, pushToast, refreshLocalTracks]
  );

  const handleDeleteLocalTrack = useCallback(
    async (trackId: string) => {
      await deleteLocalTrack(trackId);
      await refreshLocalTracks();
      pushToast('Трек удалён с устройства', 'info');
    },
    [pushToast, refreshLocalTracks]
  );

  const handleClearAllLocalTracks = useCallback(async () => {
    await clearAllLocalTracks();
    await refreshLocalTracks();
    pushToast('Список локальных треков очищен', 'info');
  }, [pushToast, refreshLocalTracks]);

  const handleUpdateLocalTrack = useCallback(
    async (trackId: string, patch: { title: string; artist: string; album?: string }) => {
      const updated = await updateLocalTrackMeta(trackId, patch);
      if (updated) {
        await refreshLocalTracks();
        engine.syncUpdatedTrack(updated);
        pushToast('Данные трека обновлены', 'success');
      }
    },
    [engine, pushToast, refreshLocalTracks]
  );

  // "По вайбу" Personalized Recommendation Wave States (как Моя волна на основе Избранного)
  const [vibeActive, setVibeActive] = useState(false);
  const [vibeLoading, setVibeLoading] = useState(false);
  const [vibeTracks, setVibeTracks] = useState<Track[]>([]);
  const [vibeSeedArtists, setVibeSeedArtists] = useState<string[]>([]);
  const [vibeCharacter, setVibeCharacter] = useState<VibeCharacter>('balance');
  const [vibeEnergy, setVibeEnergy] = useState<VibeEnergy>('any');
  const [vibeFocusArtist, setVibeFocusArtist] = useState<string>('');
  const [dislikedIds, setDislikedIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('iznofy_vibe_dislikes');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(-300) : [];
    } catch {
      return [];
    }
  });
  const vibeRefillingRef = useRef(false);

  const derivedSeedArtists = useMemo(() => {
    if (vibeSeedArtists.length > 0) return vibeSeedArtists;
    const counts = new Map<string, { display: string; score: number }>();
    for (const tr of likedTracks) {
      const raw = (tr.artist || '').split(/[,;&/]|feat\.|ft\./i)[0]?.trim();
      if (!raw || raw.length < 2) continue;
      const low = raw.toLowerCase();
      if (low === 'неизвестный исполнитель' || low === 'unknown artist') continue;
      const cur = counts.get(low);
      counts.set(low, { display: cur?.display || raw, score: (cur?.score || 0) + 1 });
    }
    return Array.from(counts.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((x) => x.display);
  }, [likedTracks, vibeSeedArtists]);

  const slimTrackForVibe = useCallback((tr: Track) => ({
    id: tr.id,
    title: tr.title,
    artist: tr.artist,
    album: tr.album || '',
    artwork: tr.artwork && !tr.artwork.startsWith('data:') ? tr.artwork : '',
    duration: tr.duration || 180,
    source: tr.source,
    sourceId: tr.sourceId,
  }), []);

  const hydrateLocalLikes = useCallback(
    (incoming: Track[]): Track[] => {
      if (localTracks.length === 0) return incoming;
      const localMap = new Map(localTracks.map((t) => [t.id, t]));
      return incoming.map((t) => {
        if (t.id?.startsWith('local:') && localMap.has(t.id)) {
          return { ...localMap.get(t.id)!, vibeReason: t.vibeReason || 'Из вашего Избранного' };
        }
        return t;
      });
    },
    [localTracks]
  );

  const launchOrRefreshVibe = useCallback(
    async (opts?: {
      character?: VibeCharacter;
      energy?: VibeEnergy;
      focusArtist?: string;
      autoPlay?: boolean;
      openTab?: boolean;
    }) => {
      const nextChar = opts?.character ?? vibeCharacter;
      const nextEnergy = opts?.energy ?? vibeEnergy;
      const nextFocus = opts?.focusArtist !== undefined ? opts.focusArtist : vibeFocusArtist;
      const shouldAutoPlay = opts?.autoPlay !== false;

      setVibeCharacter(nextChar);
      setVibeEnergy(nextEnergy);
      setVibeFocusArtist(nextFocus);
      if (opts?.openTab) setView('vibe');

      setVibeLoading(true);
      try {
        const res = await fetch('/api/vibe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            character: nextChar,
            energy: nextEnergy,
            focusArtist: nextFocus,
            liked: likedTracks.slice(0, 80).map(slimTrackForVibe),
            history: historyTracks.slice(0, 35).map(slimTrackForVibe),
            excludeIds: engine.currentTrack ? [engine.currentTrack.id] : [],
            dislikedIds,
            limit: 24,
          }),
        });
        if (!res.ok) throw new Error('vibe failed');
        const data = await res.json();
        const tracks: Track[] = hydrateLocalLikes(Array.isArray(data.tracks) ? data.tracks : []);
        if (Array.isArray(data.seedArtists) && data.seedArtists.length > 0) {
          setVibeSeedArtists(data.seedArtists);
        }
        if (tracks.length === 0) {
          pushToast('Не удалось подобрать треки — попробуйте другой фильтр', 'warn');
          return;
        }
        setVibeTracks(tracks);
        if (shouldAutoPlay) {
          setVibeActive(true);
          engine.setShuffle(false);
          engine.playTrack(tracks[0], tracks);
          pushToast(
            likedTracks.length > 0
              ? 'Волна «По вайбу» настроена по вашему Избранному'
              : 'Запущен поток «По вайбу» — ставьте ♥ для точной подстройки',
            'success'
          );
        }
      } catch {
        // Offline fallback: build infinite wave from offline cache + local tracks + liked tracks!
        const cachedRecs = await getAllOfflineSongs();
        const cachedTracks: Track[] = cachedRecs.map((r) => ({
          ...r.track,
          artwork: r.artworkDataUrl || r.track.artwork,
          vibeReason: 'Из вашего офлайн-кэша',
        }));
        const pool = [...cachedTracks, ...localTracks, ...likedTracks, ...(homeData?.flow || [])];
        const seen = new Set<string>();
        const fallback = pool
          .filter((t) => {
            if (!t?.id || dislikedIds.includes(t.id) || seen.has(t.id)) return false;
            if (!navigator.onLine && t.source !== 'local' && !isTrackOffline(t)) return false;
            seen.add(t.id);
            return true;
          })
          .sort(() => Math.random() - 0.5);
        if (fallback.length > 0) {
          setVibeTracks(fallback);
          if (shouldAutoPlay) {
            setVibeActive(true);
            engine.playTrack(fallback[0], fallback);
            pushToast(
              navigator.onLine ? 'Волна «По вайбу» запущена' : 'Офлайн-волна из сохранённых песен',
              'info'
            );
          }
        } else {
          pushToast('Не удалось загрузить поток «По вайбу»', 'warn');
        }
      } finally {
        setVibeLoading(false);
      }
    },
    [
      dislikedIds,
      engine,
      historyTracks,
      homeData?.flow,
      hydrateLocalLikes,
      likedTracks,
      pushToast,
      slimTrackForVibe,
      vibeCharacter,
      vibeEnergy,
      vibeFocusArtist,
    ]
  );

  const handleStartOrToggleVibe = useCallback(() => {
    if (vibeActive && vibeTracks.length > 0 && engine.currentTrack) {
      engine.togglePlay();
      return;
    }
    launchOrRefreshVibe({ autoPlay: true });
  }, [engine, launchOrRefreshVibe, vibeActive, vibeTracks.length]);

  const handlePlayWaveTrack = useCallback(
    (track: Track) => {
      setVibeActive(true);
      const list = vibeTracks.length > 0 ? vibeTracks : [track];
      engine.playTrack(track, list);
    },
    [engine, vibeTracks]
  );

  const handleDislikeVibeTrack = useCallback(
    (track: Track) => {
      setDislikedIds((prev) => {
        const next = Array.from(new Set([...prev, track.id])).slice(-300);
        try {
          localStorage.setItem('iznofy_vibe_dislikes', JSON.stringify(next));
        } catch {
          // ignore storage quota
        }
        return next;
      });
      setVibeTracks((prev) => prev.filter((t) => t.id !== track.id));
      pushToast(`Скрыли «${track.title}» из вашей волны`, 'info');
      engine.playNext();
    },
    [engine, pushToast]
  );

  // Keep vibeActive synchronized if the user switches to an unrelated playlist/track
  useEffect(() => {
    if (!vibeActive || !engine.currentTrack || vibeTracks.length === 0) return;
    const inWave = vibeTracks.some((t) => t.id === engine.currentTrack?.id);
    if (!inWave) {
      setVibeActive(false);
    }
  }, [engine.currentTrack, vibeActive, vibeTracks]);

  const fetchMoreVibeTracks = useCallback(async (): Promise<Track[] | null> => {
    if (vibeRefillingRef.current) return null;
    vibeRefillingRef.current = true;
    try {
      const exclude = Array.from(
        new Set([...engine.queue.map((t) => t.id), ...vibeTracks.map((t) => t.id)])
      ).slice(-120);

      // Build live seed tracks from currentTrack + recent queue + likedTracks so the wave evolves continuously!
      const liveSeeds: Track[] = [];
      if (engine.currentTrack) liveSeeds.push(engine.currentTrack);
      for (const tr of likedTracks.slice(0, 80)) {
        if (!liveSeeds.some((x) => x.id === tr.id)) liveSeeds.push(tr);
      }

      if (navigator.onLine) {
        const res = await fetch('/api/vibe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            character: vibeCharacter,
            energy: vibeEnergy,
            focusArtist: vibeFocusArtist,
            liked: liveSeeds.slice(0, 80).map(slimTrackForVibe),
            history: historyTracks.slice(0, 35).map(slimTrackForVibe),
            excludeIds: exclude,
            dislikedIds,
            limit: 20,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.tracks) && data.tracks.length > 0) {
            const fresh = hydrateLocalLikes(data.tracks);
            engine.appendQueueBatch(fresh);
            setVibeTracks((prev) => {
              const seen = new Set(prev.map((p) => p.id));
              const add = fresh.filter((f) => !seen.has(f.id));
              return add.length ? [...prev, ...add] : prev;
            });
            return fresh;
          }
        }
      }

      // Offline / fallback infinite rotation from cached songs + local tracks
      const cachedRecs = await getAllOfflineSongs();
      const cachedTracks: Track[] = cachedRecs.map((r) => ({
        ...r.track,
        artwork: r.artworkDataUrl || r.track.artwork,
        vibeReason: 'Офлайн-волна',
      }));
      const pool = [...cachedTracks, ...localTracks].filter(
        (t) => t.id && !dislikedIds.includes(t.id)
      );
      if (pool.length > 0) {
        const shuffled = pool.sort(() => Math.random() - 0.5).slice(0, 16);
        engine.appendQueueBatch(shuffled);
        setVibeTracks((prev) => [...prev, ...shuffled.filter((s) => !prev.some((p) => p.id === s.id))]);
        return shuffled;
      }
      return null;
    } catch {
      return null;
    } finally {
      vibeRefillingRef.current = false;
    }
  }, [
    dislikedIds,
    engine,
    historyTracks,
    hydrateLocalLikes,
    likedTracks,
    localTracks,
    slimTrackForVibe,
    vibeCharacter,
    vibeEnergy,
    vibeFocusArtist,
    vibeTracks,
  ]);

  // Wire end-of-queue handler so "По вайбу" NEVER stops at the end of a batch
  useEffect(() => {
    engine.setOnQueueEndRequest(vibeActive ? fetchMoreVibeTracks : null);
    return () => engine.setOnQueueEndRequest(null);
  }, [engine, fetchMoreVibeTracks, vibeActive]);

  // Infinite "По вайбу" stream: auto-append fresh personalized tracks when <= 5 songs remain
  useEffect(() => {
    if (!vibeActive || vibeLoading || vibeRefillingRef.current) return;
    if (engine.queue.length === 0) return;
    const remaining = engine.queue.length - 1 - engine.queueIndex;
    if (remaining > 5) return;
    fetchMoreVibeTracks();
  }, [engine.queue.length, engine.queueIndex, fetchMoreVibeTracks, vibeActive, vibeLoading]);

  // Search States
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSource, setSearchSource] = useState<'all' | AudioSource>('all');
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [searchCounts, setSearchCounts] = useState<{ ytmusic: number; soundcloud: number; audius: number }>({
    ytmusic: 0,
    soundcloud: 0,
    audius: 0,
  });
  const [searching, setSearching] = useState(false);
  const [searchNextPage, setSearchNextPage] = useState('');
  const [loadingMoreSearch, setLoadingMoreSearch] = useState(false);
  const [artistJumpQuery, setArtistJumpQuery] = useState<string | null>(null);

  const openArtistInYTMusic = useCallback((artist: string) => {
    if (!artist.trim()) return;
    setArtistJumpQuery(artist.trim());
    setView('ytmusic_all');
  }, []);

  const openInspectorWithTab = useCallback((tab: 'lyrics' | 'stream' | 'queue' | 'eq') => {
    setInspectorTab(tab);
    setInspectorOpen((prev) => (prev && inspectorTab === tab ? false : true));
  }, [inspectorTab]);

  // Create Playlist Modal
  const [newPlOpen, setNewPlOpen] = useState(false);
  const [newPlName, setNewPlName] = useState('');

  // Cloud E2E Account States
  const [accountSession, setAccountSession] = useState<SavedAccountSession | null>(null);
  const [accountVault, setAccountVault] = useState<AccountVault | null>(null);
  const [savedSessions, setSavedSessions] = useState<SavedAccountSession[]>(() => getSavedSessions());
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'synced' | 'offline'>('idle');
  const restoringAccountRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const countedPlayTrackIdRef = useRef<string | null>(null);
  const listenAccumForPlayRef = useRef<number>(0);

  const loadLibrary = useCallback(async () => {
    try {
      const r = await fetch('/api/library');
      if (r.ok) {
        const data = await r.json();
        const pls: Playlist[] = data.playlists || [];
        const lkd = data.liked || [];
        const hst = data.history || [];
        setPlaylists((prev) => {
          const prevMap = new Map(prev.map((p) => [p.id, p]));
          return pls.map((p) => {
            const old = prevMap.get(p.id);
            const changed =
              !old ||
              old.name !== p.name ||
              (old.tracks || []).length !== (p.tracks || []).length ||
              (old.tracks || []).map((t) => t.id).join(',') !== (p.tracks || []).map((t) => t.id).join(',');
            return {
              ...p,
              updatedAt: changed ? Date.now() : old?.updatedAt || p.updatedAt || p.createdAt || Date.now(),
            };
          });
        });
        setLikedTracks(lkd);
        setHistoryTracks(hst);
        saveGuestLibrarySnapshot({ playlists: pls, liked: lkd, history: hst });
        return;
      }
    } catch {
      // offline fallback below
    }
    const snap = loadGuestLibrarySnapshot();
    if (snap) {
      setPlaylists((prev) => (prev.length ? prev : snap.playlists || []));
      setLikedTracks((prev) => (prev.length ? prev : snap.liked || []));
      setHistoryTracks((prev) => (prev.length ? prev : snap.history || []));
    }
  }, []);

  useEffect(() => {
    refreshLocalTracks();
    const savedActive = getActiveSavedSession();
    if (savedActive) {
      restoringAccountRef.current = true;
      const cached = loadLocalVaultCache(savedActive.username);
      if (cached) {
        setAccountSession(savedActive);
        setAccountVault(cached);
        setPlaylists(cached.playlists || []);
        setLikedTracks(cached.liked || []);
        setHistoryTracks(cached.history || []);
        setDislikedIds(cached.dislikedIds || []);
        setSyncStatus('syncing');
        applyBackendLibrary({
          playlists: cached.playlists || [],
          liked: cached.liked || [],
          history: cached.history || [],
        }).finally(() => {
          pullAndMergeFromCloud(savedActive, cached)
            .then(({ vault: merged, updatedFromCloud }) => {
              setAccountVault(merged);
              if (updatedFromCloud) {
                setPlaylists(merged.playlists || []);
                setLikedTracks(merged.liked || []);
                setHistoryTracks(merged.history || []);
                setDislikedIds(merged.dislikedIds || []);
              }
              setSyncStatus('synced');
            })
            .catch(() => setSyncStatus('offline'))
            .finally(() => {
              restoringAccountRef.current = false;
            });
        });
      } else {
        restoringAccountRef.current = false;
        loadLibrary();
      }
    } else {
      loadLibrary();
    }

    (async () => {
      setHomeLoading(true);
      try {
        const r = await fetch('/api/home');
        if (r.ok) {
          const hd: HomeData = await r.json();
          setHomeData(hd);
          const firstFlow = hd.flow?.[0] || hd.ytTrending?.[0];
          if (firstFlow) {
            engine.prewarmTrack(firstFlow);
          }
        }
      } catch {
        // ignore
      } finally {
        setHomeLoading(false);
      }
    })();
    const timer = setTimeout(() => {
      if (!getActiveSavedSession()) {
        loadLibrary();
      }
    }, 4500);
    const hb = setInterval(() => {
      fetch('/api/health').catch(() => {});
    }, 8000);
    return () => {
      clearTimeout(timer);
      clearInterval(hb);
    };
  }, [loadLibrary, refreshLocalTracks]);

  // Real-time Listening Stats Tracker (accumulates seconds & plays inside active account!)
  useEffect(() => {
    if (!engine.isPlaying || !engine.currentTrack) return;
    const tr = engine.currentTrack;
    if (countedPlayTrackIdRef.current !== tr.id) {
      listenAccumForPlayRef.current = 0;
    }

    const tick = setInterval(() => {
      listenAccumForPlayRef.current += 5;
      const shouldCountPlay =
        countedPlayTrackIdRef.current !== tr.id && listenAccumForPlayRef.current >= 5;
      if (shouldCountPlay) {
        countedPlayTrackIdRef.current = tr.id;
        setHistoryTracks((prev) => [tr, ...prev.filter((x) => x.id !== tr.id)].slice(0, 60));
      }

      setAccountVault((prev) => {
        if (!prev) return prev;
        const primaryArtist = (tr.artist || 'Неизвестный артист').split(',')[0].trim();
        const artistKey = primaryArtist.toLowerCase();
        const prevArt = prev.stats?.artists?.[artistKey];
        const prevTr = prev.stats?.tracks?.[tr.id];

        return {
          ...prev,
          updatedAt: Date.now(),
          stats: {
            totalListenSeconds: (prev.stats?.totalListenSeconds || 0) + 5,
            totalPlays: (prev.stats?.totalPlays || 0) + (shouldCountPlay ? 1 : 0),
            artists: {
              ...(prev.stats?.artists || {}),
              [artistKey]: {
                artist: primaryArtist,
                plays: (prevArt?.plays || 0) + (shouldCountPlay ? 1 : 0),
                seconds: (prevArt?.seconds || 0) + 5,
                artwork: tr.artwork || prevArt?.artwork || '',
              },
            },
            tracks: {
              ...(prev.stats?.tracks || {}),
              [tr.id]: {
                track: tr,
                plays: (prevTr?.plays || 0) + (shouldCountPlay ? 1 : 0),
                seconds: (prevTr?.seconds || 0) + 5,
              },
            },
          },
        };
      });
    }, 5000);

    return () => clearInterval(tick);
  }, [engine.currentTrack, engine.isPlaying]);

  // Automatic Pull-Before-Push E2E Cloud Sync when library, profile, friends, or stats change
  useEffect(() => {
    if (!accountSession || !accountVault || restoringAccountRef.current) return;
    const syncedVault: AccountVault = {
      ...accountVault,
      updatedAt: Date.now(),
      playlists,
      liked: likedTracks,
      history: historyTracks,
      dislikedIds,
    };
    saveLocalVaultCache(accountSession.username, syncedVault);

    const t = setTimeout(async () => {
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      setSyncStatus('syncing');
      try {
        // Always pull & merge remote changes first so another device's playlist edits are never overwritten!
        const { vault: merged, updatedFromCloud } = await pullAndMergeFromCloud(
          accountSession,
          syncedVault
        );
        if (updatedFromCloud) {
          restoringAccountRef.current = true;
          setAccountVault(merged);
          setPlaylists(merged.playlists || []);
          setLikedTracks(merged.liked || []);
          setHistoryTracks(merged.history || []);
          setDislikedIds(merged.dislikedIds || []);
          setTimeout(() => {
            restoringAccountRef.current = false;
          }, 80);
        }
        const ok = await pushVaultToCloud(accountSession, merged);
        setSyncStatus(ok ? 'synced' : 'offline');
        setSavedSessions(getSavedSessions());
      } catch {
        setSyncStatus('offline');
      } finally {
        syncInFlightRef.current = false;
      }
    }, 1200);

    return () => clearTimeout(t);
  }, [
    accountSession,
    accountVault?.profileUpdatedAt,
    accountVault?.libraryUpdatedAt,
    accountVault?.friends,
    accountVault?.stats?.totalPlays,
    playlists,
    likedTracks,
    historyTracks,
    dislikedIds,
  ]);

  // Background Cloud Pull every 20s + on window focus/visibility so playlists stay live across devices
  useEffect(() => {
    if (!accountSession || !accountVault) return;
    let disposed = false;

    const runPull = async () => {
      if (disposed || syncInFlightRef.current || restoringAccountRef.current) return;
      syncInFlightRef.current = true;
      try {
        const snap: AccountVault = {
          ...accountVault,
          playlists,
          liked: likedTracks,
          history: historyTracks,
          dislikedIds,
        };
        const { vault: merged, updatedFromCloud } = await pullAndMergeFromCloud(accountSession, snap);
        if (disposed) return;
        if (updatedFromCloud) {
          restoringAccountRef.current = true;
          setAccountVault(merged);
          setPlaylists(merged.playlists || []);
          setLikedTracks(merged.liked || []);
          setHistoryTracks(merged.history || []);
          setDislikedIds(merged.dislikedIds || []);
          setTimeout(() => {
            restoringAccountRef.current = false;
          }, 80);
        }
        setSyncStatus('synced');
      } catch {
        // ignore transient network errors
      } finally {
        syncInFlightRef.current = false;
      }
    };

    const iv = setInterval(runPull, 20000);
    const onFocus = () => {
      if (document.visibilityState !== 'hidden') {
        runPull();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      disposed = true;
      clearInterval(iv);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [accountSession, accountVault, dislikedIds, historyTracks, likedTracks, playlists]);

  const handleRegisterAccount = useCallback(
    async (params: {
      username: string;
      password: string;
      displayName: string;
      bio: string;
      avatarUrl: string;
      accentColor: ProfileAccent;
      importGuestLibrary: boolean;
    }) => {
      if (!accountSession) {
        saveGuestLibrarySnapshot({ playlists, liked: likedTracks, history: historyTracks });
      }
      restoringAccountRef.current = true;
      try {
        const { session, vault, cloudSynced } = await registerAccount({
          username: params.username,
          password: params.password,
          displayName: params.displayName,
          bio: params.bio,
          avatarUrl: params.avatarUrl,
          accentColor: params.accentColor,
          initialPlaylists: params.importGuestLibrary ? playlists : [],
          initialLiked: params.importGuestLibrary ? likedTracks : [],
          initialHistory: params.importGuestLibrary ? historyTracks : [],
          initialDislikes: params.importGuestLibrary ? dislikedIds : [],
        });
        setAccountSession(session);
        setAccountVault(vault);
        setPlaylists(vault.playlists);
        setLikedTracks(vault.liked);
        setHistoryTracks(vault.history);
        setSavedSessions(getSavedSessions());
        setSyncStatus(cloudSynced ? 'synced' : 'offline');
        pushToast(`Добро пожаловать, ${vault.profile.displayName}! Аккаунт создан`, 'success');
      } finally {
        restoringAccountRef.current = false;
      }
    },
    [accountSession, dislikedIds, historyTracks, likedTracks, playlists, pushToast]
  );

  const handleLoginAccount = useCallback(
    async (username: string, password: string) => {
      if (!accountSession) {
        saveGuestLibrarySnapshot({ playlists, liked: likedTracks, history: historyTracks });
      }
      restoringAccountRef.current = true;
      try {
        const { session, vault } = await loginAccount({ username, password });
        setAccountSession(session);
        setAccountVault(vault);
        setPlaylists(vault.playlists || []);
        setLikedTracks(vault.liked || []);
        setHistoryTracks(vault.history || []);
        setDislikedIds(vault.dislikedIds || []);
        setSavedSessions(getSavedSessions());
        setSyncStatus('synced');
        pushToast(`С возвращением, ${vault.profile.displayName}! Медиатека синхронизирована`, 'success');
      } finally {
        restoringAccountRef.current = false;
      }
    },
    [accountSession, historyTracks, likedTracks, playlists, pushToast]
  );

  const handleSwitchSavedSession = useCallback(
    async (target: SavedAccountSession) => {
      if (accountSession && accountVault) {
        await pushVaultToCloud(accountSession, {
          ...accountVault,
          playlists,
          liked: likedTracks,
          history: historyTracks,
          dislikedIds,
        }).catch(() => {});
      } else {
        saveGuestLibrarySnapshot({ playlists, liked: likedTracks, history: historyTracks });
      }

      restoringAccountRef.current = true;
      try {
        const local = loadLocalVaultCache(target.username);
        if (!local) {
          pushToast('Введите пароль для повторного входа', 'info');
          return;
        }
        setAccountSession(target);
        setAccountVault(local);
        setPlaylists(local.playlists || []);
        setLikedTracks(local.liked || []);
        setHistoryTracks(local.history || []);
        setDislikedIds(local.dislikedIds || []);
        await applyBackendLibrary({
          playlists: local.playlists || [],
          liked: local.liked || [],
          history: local.history || [],
        });
        setSyncStatus('syncing');
        const { vault: merged } = await pullAndMergeFromCloud(target, local);
        setAccountVault(merged);
        setPlaylists(merged.playlists || []);
        setLikedTracks(merged.liked || []);
        setHistoryTracks(merged.history || []);
        setSyncStatus('synced');
        try {
          localStorage.setItem('iznofy_active_account_v1', target.username);
        } catch {
          // ignore
        }
        pushToast(`Переключено на @${target.username}`, 'success');
      } finally {
        restoringAccountRef.current = false;
      }
    },
    [accountSession, accountVault, dislikedIds, historyTracks, likedTracks, playlists, pushToast]
  );

  const handleLogoutAccount = useCallback(async () => {
    if (accountSession && accountVault) {
      await pushVaultToCloud(accountSession, {
        ...accountVault,
        updatedAt: Date.now(),
        playlists,
        liked: likedTracks,
        history: historyTracks,
        dislikedIds,
      }).catch(() => {});
    }
    clearActiveSessionFlag();
    setAccountSession(null);
    setAccountVault(null);
    setSyncStatus('idle');
    const guest = loadGuestLibrarySnapshot();
    await applyBackendLibrary(guest);
    await loadLibrary();
    pushToast('Вы вышли из аккаунта', 'info');
  }, [accountSession, accountVault, dislikedIds, historyTracks, likedTracks, loadLibrary, playlists, pushToast]);

  const handleManualSync = useCallback(async () => {
    if (!accountSession || !accountVault) return;
    setSyncStatus('syncing');
    try {
      const snap: AccountVault = {
        ...accountVault,
        updatedAt: Date.now(),
        playlists,
        liked: likedTracks,
        history: historyTracks,
        dislikedIds,
      };
      const { vault: merged } = await pullAndMergeFromCloud(accountSession, snap);
      const ok = await pushVaultToCloud(accountSession, merged);
      restoringAccountRef.current = true;
      setAccountVault(merged);
      setPlaylists(merged.playlists || []);
      setLikedTracks(merged.liked || []);
      setHistoryTracks(merged.history || []);
      setDislikedIds(merged.dislikedIds || []);
      setTimeout(() => {
        restoringAccountRef.current = false;
      }, 80);
      setSavedSessions(getSavedSessions());
      setSyncStatus(ok ? 'synced' : 'offline');
      pushToast(ok ? 'Облако синхронизировано' : 'Сохранено локально (офлайн)', ok ? 'success' : 'info');
    } catch {
      setSyncStatus('offline');
    }
  }, [accountSession, accountVault, dislikedIds, historyTracks, likedTracks, playlists, pushToast]);

  const handleForcePullFromCloud = useCallback(async () => {
    if (!accountSession) return;
    setSyncStatus('syncing');
    try {
      const remote = await forcePullVaultFromCloud(accountSession);
      if (!remote) {
        setSyncStatus('offline');
        pushToast('В облаке пока нет сохранённого снимка', 'warn');
        return;
      }
      restoringAccountRef.current = true;
      setAccountVault(remote);
      setPlaylists(remote.playlists || []);
      setLikedTracks(remote.liked || []);
      setHistoryTracks(remote.history || []);
      setDislikedIds(remote.dislikedIds || []);
      setTimeout(() => {
        restoringAccountRef.current = false;
      }, 80);
      setSyncStatus('synced');
      pushToast('Плейлисты и лайки загружены из облака', 'success');
    } catch {
      setSyncStatus('offline');
      pushToast('Не удалось загрузить данные из облака', 'warn');
    }
  }, [accountSession, pushToast]);

  const handleUpdateProfile = useCallback(
    async (patch: {
      displayName: string;
      bio: string;
      avatarUrl: string;
      accentColor: ProfileAccent;
    }) => {
      if (!accountSession || !accountVault) return;
      const now = Date.now();
      const updated: AccountVault = {
        ...accountVault,
        updatedAt: now,
        profileUpdatedAt: now,
        profile: {
          ...accountVault.profile,
          displayName: patch.displayName,
          bio: patch.bio,
          avatarUrl: patch.avatarUrl,
          accentColor: patch.accentColor,
        },
        playlists,
        liked: likedTracks,
        history: historyTracks,
        dislikedIds,
      };
      setAccountVault(updated);
      setSyncStatus('syncing');
      const ok = await pushVaultToCloud(accountSession, updated);
      setSavedSessions(getSavedSessions());
      setSyncStatus(ok ? 'synced' : 'offline');
    },
    [accountSession, accountVault, dislikedIds, historyTracks, likedTracks, playlists]
  );

  const handleSaveFriend = useCallback(
    (friend: SavedFriend) => {
      setAccountVault((prev) => {
        if (!prev) return prev;
        const filtered = (prev.friends || []).filter((f) => f.code !== friend.code);
        return {
          ...prev,
          updatedAt: Date.now(),
          friends: [friend, ...filtered],
        };
      });
      pushToast(`${friend.displayName} добавлен(а) в Мои друзья`, 'success');
    },
    [pushToast]
  );

  const handleRemoveFriend = useCallback(
    (code: string) => {
      setAccountVault((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          updatedAt: Date.now(),
          friends: (prev.friends || []).filter((f) => f.code !== code),
        };
      });
      pushToast('Удалено из списка друзей', 'info');
    },
    [pushToast]
  );

  const likedIds = useMemo(() => new Set(likedTracks.map((t) => t.id)), [likedTracks]);

  const handleToggleLike = useCallback(
    async (track: Track) => {
      try {
        const r = await fetch('/api/likes/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ track }),
        });
        if (r.ok) {
          const { liked } = await r.json();
          const now = Date.now();
          setLikedTracks((prev) =>
            liked ? [track, ...prev.filter((t) => t.id !== track.id)] : prev.filter((t) => t.id !== track.id)
          );
          setAccountVault((prev) => {
            if (!prev) return prev;
            const nextDeleted = { ...(prev.deletedLikedIds || {}) };
            if (liked) {
              delete nextDeleted[track.id];
            } else {
              nextDeleted[track.id] = now;
            }
            return {
              ...prev,
              libraryUpdatedAt: now,
              deletedLikedIds: nextDeleted,
            };
          });
          pushToast(liked ? 'В избранном' : 'Удалено из избранного', 'info');
        }
      } catch {
        // ignore
      }
    },
    [pushToast]
  );

  const handleAddToPlaylist = useCallback(
    async (playlistId: string, track: Track) => {
      try {
        const r = await fetch(`/api/playlists/${playlistId}/tracks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ track }),
        });
        if (r.ok) {
          const now = Date.now();
          await loadLibrary();
          setPlaylists((prev) =>
            prev.map((p) => (p.id === playlistId ? { ...p, updatedAt: now } : p))
          );
          setAccountVault((prev) => (prev ? { ...prev, libraryUpdatedAt: now } : prev));
          pushToast('Добавлено в плейлист', 'success');
        }
      } catch {
        // ignore
      }
    },
    [loadLibrary, pushToast]
  );

  const handleRemoveFromPlaylist = useCallback(
    async (playlistId: string, trackId: string) => {
      try {
        const r = await fetch(`/api/playlists/${playlistId}/tracks/${encodeURIComponent(trackId)}`, {
          method: 'DELETE',
        });
        if (r.ok) {
          const now = Date.now();
          await loadLibrary();
          setPlaylists((prev) =>
            prev.map((p) => (p.id === playlistId ? { ...p, updatedAt: now } : p))
          );
          setAccountVault((prev) => (prev ? { ...prev, libraryUpdatedAt: now } : prev));
          pushToast('Удалено из плейлиста', 'info');
        }
      } catch {
        // ignore
      }
    },
    [loadLibrary, pushToast]
  );

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlName.trim()) return;
    const r = await fetch('/api/playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newPlName.trim() }),
    });
    if (r.ok) {
      const now = Date.now();
      const created: Playlist = await r.json();
      await loadLibrary();
      setPlaylists((prev) =>
        prev.map((p) => (p.id === created.id ? { ...p, updatedAt: now } : p))
      );
      setAccountVault((prev) => (prev ? { ...prev, libraryUpdatedAt: now } : prev));
      setNewPlName('');
      setNewPlOpen(false);
      setActivePlaylistId(created.id);
      setView('playlist');
      pushToast(`Плейлист «${created.name}» создан`, 'success');
    }
  };

  const handleDeletePlaylist = async (pl: Playlist) => {
    const now = Date.now();
    await fetch(`/api/playlists/${pl.id}`, { method: 'DELETE' });
    setAccountVault((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        libraryUpdatedAt: now,
        deletedPlaylistIds: {
          ...(prev.deletedPlaylistIds || {}),
          [pl.id]: now,
        },
      };
    });
    await loadLibrary();
    setView('library');
    pushToast(`Плейлист «${pl.name}» удалён`, 'info');
  };

  const exportPlaylistM3U = (pl: Playlist) => {
    const lines = ['#EXTM3U', `#PLAYLIST:${pl.name}`];
    for (const t of pl.tracks) {
      lines.push(`#EXTINF:${t.duration || 0},${t.artist} - ${t.title}`);
      lines.push(`iznofy://${t.source}/${t.sourceId}`);
    }
    const blob = new Blob([lines.join('\n')], { type: 'audio/x-mpegurl;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${pl.name.replace(/\s+/g, '_')}.m3u`;
    a.click();
    pushToast('Экспортировано в .M3U', 'success');
  };

  const handleSaveSelectionAsPlaylist = useCallback(
    async (name: string, tracksToSave: Track[]) => {
      try {
        const res = await fetch('/api/playlists/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, tracks: tracksToSave }),
        });
        if (res.ok) {
          const now = Date.now();
          const pl: Playlist = await res.json();
          await loadLibrary();
          setPlaylists((prev) =>
            prev.map((p) => (p.id === pl.id ? { ...p, updatedAt: now } : p))
          );
          setAccountVault((prev) => (prev ? { ...prev, libraryUpdatedAt: now } : prev));
          setActivePlaylistId(pl.id);
          setView('playlist');
          pushToast(`Сохранено: «${pl.name}»`, 'success');
          return;
        }
        const cr = await fetch('/api/playlists', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        if (cr.ok) {
          const now = Date.now();
          const created: Playlist = await cr.json();
          for (const tr of tracksToSave.slice(0, 1488)) {
            await fetch(`/api/playlists/${created.id}/tracks`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ track: tr }),
            });
          }
          await loadLibrary();
          setPlaylists((prev) =>
            prev.map((p) => (p.id === created.id ? { ...p, updatedAt: now } : p))
          );
          setAccountVault((prev) => (prev ? { ...prev, libraryUpdatedAt: now } : prev));
          setActivePlaylistId(created.id);
          setView('playlist');
          pushToast(`Сохранено: «${created.name}»`, 'success');
        }
      } catch {
        pushToast('Не удалось сохранить плейлист', 'warn');
      }
    },
    [loadLibrary, pushToast]
  );

  const executeSearch = useCallback(
    async (q: string, src: 'all' | AudioSource) => {
      const trimmed = q.trim();
      if (!trimmed) return;
      const ql = trimmed.toLowerCase();
      const localMatches = localTracks.filter(
        (t) =>
          t.title.toLowerCase().includes(ql) ||
          t.artist.toLowerCase().includes(ql) ||
          (t.album || '').toLowerCase().includes(ql)
      );

      if (src === 'local') {
        setSearchResults(localMatches);
        setSearchNextPage('');
        return;
      }

      setSearching(true);
      setSearchNextPage('');
      try {
        const r = await fetch(
          `/api/search?q=${encodeURIComponent(trimmed)}&source=${src}&limit=30`
        );
        if (r.ok) {
          const data = await r.json();
          const remoteTracks: Track[] = data.tracks || [];
          setSearchResults(src === 'all' ? [...localMatches, ...remoteTracks] : remoteTracks);
          setSearchNextPage(data.nextPage || '');
          if (src === 'all' && data.counts) {
            setSearchCounts(data.counts);
          }
        } else if (src === 'all' && localMatches.length > 0) {
          setSearchResults(localMatches);
        }
      } catch {
        if (localMatches.length > 0) {
          setSearchResults(localMatches);
        } else {
          pushToast('Ошибка поиска', 'warn');
        }
      } finally {
        setSearching(false);
      }
    },
    [localTracks, pushToast]
  );

  const loadMoreSearchTracks = useCallback(async () => {
    if (!searchQuery.trim() || !searchNextPage) return;
    setLoadingMoreSearch(true);
    try {
      const r = await fetch(
        `/api/ytmusic/catalog?q=${encodeURIComponent(searchQuery.trim())}&filter=music_songs&nextpage=${encodeURIComponent(searchNextPage)}`
      );
      if (r.ok) {
        const data = await r.json();
        const extra: Track[] = data.tracks || [];
        setSearchNextPage(data.nextPage || '');
        setSearchResults((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          const merged = [...prev];
          for (const it of extra) {
            if (!seen.has(it.id)) {
              seen.add(it.id);
              merged.push(it);
            }
          }
          return merged;
        });
        setSearchCounts((c) => ({ ...c, ytmusic: c.ytmusic + extra.length }));
      }
    } catch {
      // ignore
    } finally {
      setLoadingMoreSearch(false);
    }
  }, [searchQuery, searchNextPage]);

  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) || null,
    [activePlaylistId, playlists]
  );

  const ambientArtwork =
    engine.currentTrack?.artwork ||
    homeData?.ytTrending?.[0]?.artwork ||
    homeData?.flow?.[0]?.artwork ||
    '';

  return (
    <div
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setGlobalDragOver(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
        }
      }}
      className="relative h-screen w-screen flex flex-col bg-[#05080c] text-slate-100 overflow-hidden select-none"
    >
      {/* Global Drag & Drop Frosted Overlay */}
      {globalDragOver && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={() => setGlobalDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setGlobalDragOver(false);
            if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
              handleImportDeviceFiles(e.dataTransfer.files);
            }
          }}
          className="fixed inset-0 z-[60] bg-[#05080c]/75 backdrop-blur-2xl flex items-center justify-center p-6"
        >
          <div className="max-w-md w-full rounded-3xl border-2 border-dashed border-emerald-300/60 bg-emerald-400/[0.08] p-10 text-center space-y-3 pointer-events-none">
            <div className="w-16 h-16 mx-auto rounded-2xl iz-glass-pill flex items-center justify-center text-emerald-300">
              <Upload className="w-7 h-7" />
            </div>
            <div className="text-lg font-semibold text-white">
              Отпустите файлы, чтобы добавить в «Треки на устройстве»
            </div>
            <p className="text-xs text-white/55">
              MP3, FLAC, WAV, M4A, OGG, OPUS и файлы караоке .LRC
            </p>
          </div>
        </div>
      )}
      {/* Living Translucent Ambient Backdrop (gives real depth to glass panels!) */}
      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        {ambientArtwork && (
          <img
            src={ambientArtwork}
            alt=""
            className="absolute inset-0 w-full h-full object-cover opacity-[0.42] blur-[120px] saturate-[180%] scale-125 transition-all duration-1000"
          />
        )}
        <div
          className="absolute -top-1/4 -left-1/6 w-[55vw] h-[55vw] rounded-full opacity-[0.22] blur-[130px] animate-slow-drift"
          style={{ background: 'radial-gradient(circle, #34f5a6 0%, transparent 70%)' }}
        />
        <div
          className="absolute -bottom-1/4 -right-1/6 w-[55vw] h-[55vw] rounded-full opacity-[0.20] blur-[130px] animate-slow-drift"
          style={{ background: 'radial-gradient(circle, #38bdf8 0%, transparent 70%)' }}
        />
        <div className="absolute inset-0 bg-[#05080c]/58" />
      </div>

      {/* Minimalist Frosted Toasts */}
      <div className="fixed top-4 right-4 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="px-4 py-2 rounded-full text-xs font-medium iz-glass-popover text-white/90 transition-all"
          >
            {t.msg}
          </div>
        ))}
      </div>

      {/* Minimalist Create Playlist Modal */}
      {newPlOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={handleCreatePlaylist}
            className="w-full max-w-sm rounded-3xl iz-glass-popover p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-white">Новый плейлист</h3>
            <input
              type="text"
              autoFocus
              value={newPlName}
              onChange={(e) => setNewPlName(e.target.value)}
              placeholder="Название плейлиста"
              className="w-full iz-glass-input rounded-2xl px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewPlOpen(false)}
                className="px-4 py-2 rounded-full iz-glass-pill text-white/70 hover:text-white text-xs font-medium cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-full bg-white text-slate-950 text-xs font-semibold cursor-pointer"
              >
                Создать
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Floating Translucent Workspace Islands */}
      <div className="relative z-10 flex-1 flex min-h-0 p-2 sm:p-3 pb-2 gap-2.5 overflow-hidden">
        {/* Left Floating Glass Sidebar */}
        <aside className="hidden md:flex w-56 lg:w-60 rounded-3xl iz-glass-shell flex-col shrink-0 overflow-hidden">
          {/* Minimalist Brand */}
          <div
            onClick={() => setView('home')}
            className="px-5 pt-5 pb-3 flex items-center gap-3 cursor-pointer group"
          >
            <img
              src="/icon-192.png"
              alt="IZNOFY"
              className="w-8 h-8 rounded-xl opacity-95 group-hover:scale-105 transition"
            />
            <span className="text-[15px] font-semibold tracking-[0.14em] text-white/95">
              IZNOFY
            </span>
          </div>

          {/* Minimalist Sidebar Account Card */}
          <div className="px-2.5 pb-2.5">
            <button
              onClick={() => setView('account')}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-2xl transition cursor-pointer ${
                view === 'account'
                  ? 'bg-white/[0.12] border border-white/[0.14]'
                  : 'bg-white/[0.035] hover:bg-white/[0.075] border border-white/[0.06]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {accountVault ? (
                  <UserAvatar
                    avatarUrl={accountVault.profile.avatarUrl}
                    name={accountVault.profile.displayName}
                    sizeClass="w-7 h-7"
                    textClass="text-[10px]"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center shrink-0">
                    <UserCircle2 className="w-4 h-4 text-emerald-300" />
                  </div>
                )}
                <div className="min-w-0 text-left">
                  <div className="text-xs font-semibold text-white truncate">
                    {accountVault ? accountVault.profile.displayName : 'Аккаунт и облако'}
                  </div>
                  <div className="text-[10px] text-white/45 truncate">
                    {accountVault ? `@${accountVault.profile.username}` : 'Войти • ПК ↔ Android'}
                  </div>
                </div>
              </div>
              {accountVault && (
                <span
                  title={syncStatus === 'synced' ? 'Синхронизировано' : 'Облако'}
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    syncStatus === 'syncing'
                      ? 'bg-amber-300 animate-pulse'
                      : syncStatus === 'offline'
                        ? 'bg-white/30'
                        : 'bg-emerald-400 shadow-[0_0_6px_rgba(52,245,166,0.85)]'
                  }`}
                />
              )}
            </button>
          </div>

          {/* Clean Minimalist Navigation */}
          <nav className="px-2.5 space-y-0.5">
            {[
              { id: 'home' as const, label: 'Главная', icon: Compass },
              { id: 'vibe' as const, label: 'По вайбу', icon: Sparkles, live: vibeActive && engine.isPlaying },
              { id: 'audiobooks' as const, label: 'Аудиокниги', icon: BookOpen },
              { id: 'ytmusic_all' as const, label: 'YT Music', icon: Disc3 },
              { id: 'offline' as const, label: 'Офлайн-кэш', icon: CloudOff, count: offlineCount },
              { id: 'local' as const, label: 'На устройстве', icon: HardDrive, count: localTracks.length },
              { id: 'search' as const, label: 'Поиск', icon: Search },
              { id: 'transfer' as const, label: 'Перенос', icon: ArrowRightLeft },
              { id: 'library' as const, label: 'Медиатека', icon: FolderHeart },
              { id: 'liked' as const, label: 'Избранное', icon: Heart, count: likedTracks.length },
            ].map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setView(item.id);
                    if (item.id === 'vibe' && vibeTracks.length === 0 && !vibeLoading) {
                      launchOrRefreshVibe({ autoPlay: false });
                    }
                  }}
                  className={`w-full flex items-center justify-between px-3.5 py-2 rounded-2xl text-[13px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-white/[0.11] text-white border border-white/[0.1]'
                      : 'text-white/55 hover:text-white/90 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Icon
                      className={`w-4 h-4 ${
                        item.id === 'vibe'
                          ? 'text-emerald-300'
                          : active
                            ? 'text-white'
                            : 'text-white/50'
                      }`}
                    />
                    <span>{item.label}</span>
                  </div>
                  {'live' in item && item.live ? (
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(52,245,166,0.9)]" />
                  ) : (
                    typeof item.count === 'number' &&
                    item.count > 0 && (
                      <span className="text-[11px] font-mono-num text-white/35">{item.count}</span>
                    )
                  )}
                </button>
              );
            })}
          </nav>

          {/* Minimalist Playlists Section */}
          <div className="mt-5 px-4 flex items-center justify-between">
            <span className="text-[10px] font-medium uppercase tracking-widest text-white/35">
              Плейлисты
            </span>
            <button
              onClick={() => setNewPlOpen(true)}
              title="Новый плейлист"
              className="p-1 rounded-full text-white/40 hover:text-white hover:bg-white/10 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-0.5">
            {playlists.map((pl) => {
              const active = view === 'playlist' && activePlaylistId === pl.id;
              return (
                <button
                  key={pl.id}
                  onClick={() => {
                    setActivePlaylistId(pl.id);
                    setView('playlist');
                  }}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-2xl text-left transition cursor-pointer ${
                    active ? 'bg-white/[0.1] text-white' : 'text-white/60 hover:text-white/90 hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="relative w-8 h-8 rounded-xl overflow-hidden bg-white/[0.06] shrink-0 border border-white/[0.08]">
                    {pl.cover ? (
                      <img src={pl.cover} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-white/10" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{pl.name}</div>
                    <div className="flex items-center gap-1 text-[10px] text-white/35 mt-0.5">
                      <PlatformIcon platform={pl.originPlatform} className="w-2.5 h-2.5 opacity-80" />
                      <span>{pl.trackCount}</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Quiet Minimalist App Download & Update Footer */}
          <div className="px-3 py-2.5 border-t border-white/[0.06] space-y-2">
            <div className="flex items-center justify-between px-1 text-[10px] text-white/45">
              <span className="font-mono-num">
                v{updateInfo?.currentVersion || '7.5.1'}
                {updateInfo?.hasUpdate ? ` → v${updateInfo.latestVersion}` : ''}
              </span>
              <button
                onClick={() => checkAppUpdate(true)}
                disabled={checkingUpdate}
                className="flex items-center gap-1 hover:text-white transition cursor-pointer"
                title="Проверить обновления на GitHub"
              >
                <RefreshCw className={`w-2.5 h-2.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                <span>{updateInfo?.hasUpdate ? 'Обновить' : 'Проверить'}</span>
              </button>
            </div>
            <div className="flex items-center justify-between gap-1.5">
              <a
                href={updateInfo?.windowsUrl || 'https://github.com/iznorabotyaga-debug/iznofy/releases/latest/download/IZNOFY-Windows-Setup.exe'}
                download="IZNOFY-Windows-Setup.exe"
                className="flex-1 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-center text-[11px] font-medium text-white/70 hover:text-white flex items-center justify-center gap-1 transition"
                title="Скачать установщик для Windows (.exe)"
              >
                <Download className="w-3 h-3 opacity-70" />
                <span>Win .EXE</span>
              </a>
              <a
                href={updateInfo?.androidUrl || 'https://github.com/iznorabotyaga-debug/iznofy/releases/latest/download/IZNOFY-Android.apk'}
                download="IZNOFY-Android.apk"
                className="flex-1 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-center text-[11px] font-medium text-white/70 hover:text-white flex items-center justify-center gap-1 transition"
                title="Скачать приложение для Android (.apk)"
              >
                <Download className="w-3 h-3 opacity-70" />
                <span>Android</span>
              </a>
            </div>
          </div>
        </aside>

        {/* Center Floating Translucent Stage */}
        <main className="flex-1 flex flex-col min-w-0 rounded-3xl iz-glass-shell overflow-hidden">
          {/* Sheer Minimalist Top Bar */}
          <header className="px-4 sm:px-6 py-3 border-b border-white/[0.06] flex items-center justify-between gap-3 shrink-0">
            <div
              onClick={() => setView('home')}
              className="flex items-center gap-2 md:hidden cursor-pointer shrink-0"
            >
              <img src="/icon-192.png" alt="IZNOFY" className="w-7 h-7 rounded-xl" />
              <span className="font-semibold tracking-wider text-white text-sm">IZNOFY</span>
            </div>

            {/* Frosted Pill Search */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setView('search');
                executeSearch(searchQuery, searchSource);
              }}
              className="flex-1 max-w-md relative"
            >
              <Search className="w-3.5 h-3.5 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => {
                  if (view !== 'search' && searchQuery) setView('search');
                }}
                placeholder="Поиск песен, артистов, альбомов..."
                className="w-full iz-glass-input rounded-full pl-9 pr-4 py-1.5 text-xs sm:text-[13px] text-white placeholder:text-white/35 focus:outline-none"
              />
            </form>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => {
                  setView('vibe');
                  if (!vibeActive) {
                    launchOrRefreshVibe({ autoPlay: true });
                  }
                }}
                className={`hidden sm:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition cursor-pointer ${
                  vibeActive && engine.isPlaying
                    ? 'bg-emerald-400/20 border border-emerald-300/35 text-emerald-200'
                    : 'iz-glass-pill hover:bg-white/[0.1] text-white/85 hover:text-white'
                }`}
                title="Персональный поток «По вайбу» на основе Избранного"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
                <span>По вайбу</span>
              </button>

              <button
                onClick={() => setView('local')}
                className="hidden md:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/80 hover:text-white text-xs font-medium transition cursor-pointer"
                title="Треки на устройстве"
              >
                <HardDrive className="w-3.5 h-3.5 text-emerald-300/85" />
                <span>На устройстве</span>
              </button>

              <button
                onClick={() => setView('transfer')}
                className="hidden lg:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/80 hover:text-white text-xs font-medium transition cursor-pointer"
              >
                <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-300/80" />
                <span>Импорт</span>
              </button>

              <button
                onClick={() => setView('account')}
                title={accountVault ? `Профиль @${accountVault.profile.username}` : 'Войти или создать аккаунт'}
                className={`inline-flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full text-xs font-medium transition cursor-pointer ${
                  view === 'account'
                    ? 'bg-white text-slate-950 font-semibold'
                    : 'iz-glass-pill hover:bg-white/[0.1] text-white/90'
                }`}
              >
                {accountVault ? (
                  <>
                    <UserAvatar
                      avatarUrl={accountVault.profile.avatarUrl}
                      name={accountVault.profile.displayName}
                      sizeClass="w-6 h-6"
                      textClass="text-[10px]"
                    />
                    <span className="hidden sm:inline max-w-[110px] truncate">
                      {accountVault.profile.displayName}
                    </span>
                  </>
                ) : (
                  <>
                    <UserCircle2 className="w-4 h-4 text-emerald-300 ml-1" />
                    <span>Войти</span>
                  </>
                )}
              </button>

              <button
                onClick={() => setInspectorOpen((v) => !v)}
                title="Боковая панель (Текст, Поток, Очередь, Эквалайзер)"
                className={`p-2 rounded-full transition cursor-pointer ${
                  inspectorOpen
                    ? 'bg-white/15 text-white'
                    : 'iz-glass-pill text-white/55 hover:text-white hover:bg-white/[0.1]'
                }`}
              >
                <PanelRight className="w-4 h-4" />
              </button>
            </div>
          </header>

          {updateInfo?.hasUpdate && !updateBannerDismissed && (
            <div className="px-4 sm:px-6 py-2.5 border-b border-emerald-400/20 bg-emerald-400/[0.08] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-4 h-4 text-emerald-300 shrink-0" />
                <span className="text-xs sm:text-[13px] font-medium text-white truncate">
                  Доступно обновление <span className="text-emerald-300 font-semibold">IZNOFY v{updateInfo.latestVersion}</span>
                  <span className="hidden sm:inline text-white/55 ml-1.5">(установлена v{updateInfo.currentVersion})</span>
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {updateInfo.canSelfInstall && (
                  <button
                    onClick={handleInstallWindowsUpdate}
                    disabled={installingUpdate}
                    className="px-3.5 py-1 rounded-full bg-emerald-400 text-slate-950 text-xs font-semibold hover:bg-emerald-300 transition flex items-center gap-1.5 cursor-pointer"
                  >
                    {installingUpdate ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>{installingUpdate ? 'Загрузка...' : 'Обновить сейчас'}</span>
                  </button>
                )}
                {(updateInfo.platform === 'android' || updateInfo.platform === 'web') && (
                  <a
                    href={updateInfo.androidGithubUrl}
                    download="IZNOFY-Android.apk"
                    className="px-3 py-1 rounded-full bg-emerald-400 text-slate-950 text-xs font-semibold hover:bg-emerald-300 transition flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Android .APK</span>
                  </a>
                )}
                {updateInfo.platform !== 'android' && (
                  <a
                    href={updateInfo.windowsGithubUrl}
                    download="IZNOFY-Windows-Setup.exe"
                    className="px-3 py-1 rounded-full iz-glass-pill hover:bg-white/15 text-xs font-medium text-white flex items-center gap-1 transition"
                  >
                    <Download className="w-3.5 h-3.5 text-sky-300" />
                    <span>Win .EXE</span>
                  </a>
                )}
                <button
                  onClick={() => setUpdateBannerDismissed(true)}
                  className="p-1 rounded-full text-white/45 hover:text-white hover:bg-white/10 transition cursor-pointer"
                  title="Скрыть"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Mobile Minimalist Navigation Pills */}
          <div className="flex md:hidden items-center gap-1.5 px-4 py-2 border-b border-white/[0.05] overflow-x-auto shrink-0">
            {[
              { id: 'home' as const, label: 'Главная' },
              { id: 'vibe' as const, label: '✦ По вайбу' },
              { id: 'audiobooks' as const, label: 'Аудиокниги' },
              {
                id: 'account' as const,
                label: accountVault ? `@${accountVault.profile.username}` : 'Аккаунт',
              },
              { id: 'ytmusic_all' as const, label: 'YT Music' },
              { id: 'offline' as const, label: `Офлайн (${offlineCount})` },
              { id: 'local' as const, label: 'На устройстве' },
              { id: 'search' as const, label: 'Поиск' },
              { id: 'transfer' as const, label: 'Импорт' },
              { id: 'library' as const, label: 'Медиатека' },
              { id: 'liked' as const, label: 'Избранное' },
            ].map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  setView(m.id);
                  if (m.id === 'vibe' && vibeTracks.length === 0 && !vibeLoading) {
                    launchOrRefreshVibe({ autoPlay: false });
                  }
                }}
                className={`px-3 py-1 rounded-full text-xs font-medium shrink-0 transition ${
                  view === m.id ? 'bg-white text-slate-950' : 'iz-glass-pill text-white/65'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Scrollable Translucent Content Area */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-7 py-6">
            {/* VIEW: HOME */}
            {view === 'home' && (
              <div className="max-w-5xl mx-auto space-y-8 pb-8">
                {/* Serene Minimalist Frosted Hero with "По вайбу" (как Моя волна на основе Избранного) */}
                <div className="relative rounded-3xl iz-card-glass p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 overflow-hidden">
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'radial-gradient(circle at 82% 35%, rgba(52,245,166,0.13) 0%, rgba(56,189,248,0.06) 40%, transparent 72%)',
                    }}
                  />
                  <div className="relative z-10 space-y-3 max-w-xl">
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full iz-glass-pill text-[11px] font-medium text-emerald-200/90">
                      <Sparkles className="w-3 h-3 text-emerald-300" />
                      <span>
                        По вайбу · персональная волна на основе Избранного
                        {likedTracks.length > 0 ? ` (${likedTracks.length} ♥)` : ''}
                      </span>
                    </div>
                    <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white leading-snug">
                      Чистый звук без границ
                    </h1>
                    <p className="text-xs sm:text-sm text-white/50 leading-relaxed">
                      Бесконечный поток «По вайбу» подстраивается под ваши лайки из Избранного, открывает новых артистов и объединяет весь YT Music, SoundCloud и Audius с живым караоке.
                    </p>

                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
                      <button
                        onClick={() => {
                          if (vibeActive && vibeTracks.length > 0) {
                            engine.togglePlay();
                          } else {
                            launchOrRefreshVibe({ autoPlay: true });
                          }
                        }}
                        disabled={vibeLoading}
                        className="px-5 py-2.5 rounded-full bg-white hover:bg-white/90 text-slate-950 font-semibold text-xs sm:text-sm flex items-center gap-2 shadow-[0_8px_28px_rgba(52,245,166,0.22)] transition cursor-pointer disabled:opacity-50"
                      >
                        {vibeLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-950" />
                        ) : vibeActive && engine.isPlaying ? (
                          <Pause className="w-3.5 h-3.5 fill-slate-950" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-slate-950" />
                        )}
                        <span>По вайбу</span>
                      </button>

                      <button
                        onClick={() => {
                          setView('vibe');
                          if (vibeTracks.length === 0 && !vibeLoading) {
                            launchOrRefreshVibe({ autoPlay: false });
                          }
                        }}
                        className="px-4 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-emerald-200 font-medium text-xs sm:text-sm flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
                        <span>Настроить волну</span>
                      </button>

                      <button
                        onClick={() => setView('ytmusic_all')}
                        className="px-4 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/90 font-medium text-xs sm:text-sm flex items-center gap-2 transition cursor-pointer"
                      >
                        <YTMusicIcon className="w-4 h-4" />
                        <span>Весь YT Music</span>
                      </button>

                      <button
                        onClick={() => setView('local')}
                        className="px-4 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-white/90 font-medium text-xs sm:text-sm flex items-center gap-2 transition cursor-pointer"
                      >
                        <LocalDeviceIcon className="w-4 h-4" />
                        <span>На устройстве</span>
                      </button>
                    </div>

                    {/* Quick Vibe Presets right on Home (как быстрые пресеты Моей волны) */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {[
                        { label: 'Незнакомое', char: 'discovery' as VibeCharacter, en: 'any' as VibeEnergy, icon: Sparkles },
                        { label: 'Любимое ♥', char: 'familiar' as VibeCharacter, en: 'any' as VibeEnergy, icon: Heart },
                        { label: 'Бодрое', char: 'balance' as VibeCharacter, en: 'drive' as VibeEnergy, icon: Flame },
                        { label: 'Спокойное', char: 'balance' as VibeCharacter, en: 'chill' as VibeEnergy, icon: Wind },
                        { label: 'Тёмный вайб', char: 'balance' as VibeCharacter, en: 'dark' as VibeEnergy, icon: Moon },
                      ].map((preset) => {
                        const PIcon = preset.icon;
                        const activePreset =
                          vibeActive && vibeCharacter === preset.char && vibeEnergy === preset.en;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              launchOrRefreshVibe({
                                character: preset.char,
                                energy: preset.en,
                                autoPlay: true,
                                openTab: true,
                              })
                            }
                            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                              activePreset
                                ? 'bg-emerald-400/20 border-emerald-300/40 text-emerald-100'
                                : 'bg-white/[0.035] border-white/[0.07] text-white/60 hover:bg-white/[0.09] hover:text-white'
                            }`}
                          >
                            <PIcon className="w-3 h-3 opacity-80" />
                            <span>{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div
                    onClick={() => {
                      setView('vibe');
                      if (!vibeActive) launchOrRefreshVibe({ autoPlay: true });
                    }}
                    title="Открыть «По вайбу»"
                    className="relative z-10 hidden sm:flex items-center justify-center shrink-0 cursor-pointer group"
                  >
                    <div
                      className={`w-28 h-28 rounded-full flex flex-col items-center justify-center gap-1 border border-emerald-300/25 bg-gradient-to-br from-emerald-400/20 via-sky-400/15 to-transparent shadow-[0_0_45px_rgba(52,245,166,0.2)] group-hover:scale-105 transition duration-300 ${
                        vibeActive && engine.isPlaying ? 'animate-pulse' : ''
                      }`}
                    >
                      <Sparkles className="w-6 h-6 text-emerald-300" />
                      <span className="text-xs font-semibold text-white">По вайбу</span>
                      <span className="text-[10px] text-white/55">
                        {vibeActive && engine.isPlaying ? 'В эфире' : 'Старт'}
                      </span>
                    </div>
                  </div>
                </div>

                {homeLoading ? (
                  <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-white/40">
                    <Loader2 className="w-5 h-5 text-white/70 animate-spin" />
                    <span className="text-xs">Загрузка...</span>
                  </div>
                ) : (
                  <>
                    {/* Section 0: Local Device Tracks ("Треки на устройстве") */}
                    {localTracks.length > 0 ? (
                      <section className="space-y-3">
                        <div className="flex items-center justify-between px-1">
                          <div className="flex items-center gap-2">
                            <LocalDeviceIcon className="w-4 h-4 opacity-95" />
                            <h2 className="text-base font-semibold text-white/95">Треки на устройстве</h2>
                          </div>
                          <div className="flex items-center gap-4">
                            <button
                              onClick={() => engine.playTrack(localTracks[0], localTracks)}
                              className="text-xs font-medium text-white/55 hover:text-white transition cursor-pointer"
                            >
                              Врубить всё
                            </button>
                            <button
                              onClick={() => setView('local')}
                              className="text-xs font-medium text-emerald-300/90 hover:text-emerald-200 transition cursor-pointer"
                            >
                              Управление ({localTracks.length}) →
                            </button>
                          </div>
                        </div>
                        <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
                          {localTracks.slice(0, 5).map((tr, i) => (
                            <TrackRow
                              key={tr.id}
                              track={tr}
                              index={i}
                              isActive={engine.currentTrack?.id === tr.id}
                              isPlaying={engine.isPlaying}
                              isLoading={engine.isLoading}
                              isLiked={likedIds.has(tr.id)}
                              playlists={playlists}
                              onPlay={() => engine.playTrack(tr, localTracks)}
                              onToggleLike={handleToggleLike}
                              onAddToQueue={engine.addToQueue}
                              onAddToPlaylist={handleAddToPlaylist}
                            />
                          ))}
                        </div>
                      </section>
                    ) : (
                      <div
                        onClick={() => setView('local')}
                        className="rounded-3xl iz-card-glass hover:bg-white/[0.06] px-5 py-4 flex items-center justify-between gap-4 transition cursor-pointer group"
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div className="w-10 h-10 rounded-2xl iz-glass-pill flex items-center justify-center shrink-0">
                            <LocalDeviceIcon className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-white">
                              Треки на устройстве · Врубай своё
                            </div>
                            <div className="text-xs text-white/45 truncate">
                              Добавляйте любые MP3, FLAC, WAV, M4A с компьютера или телефона — даже если редкого трека нет в сети
                            </div>
                          </div>
                        </div>
                        <span className="px-3.5 py-1.5 rounded-full bg-white text-slate-950 text-xs font-semibold shrink-0 group-hover:scale-105 transition">
                          + Добавить
                        </span>
                      </div>
                    )}

                    {/* Section 1: YT Music Hits */}
                    {homeData?.ytTrending && homeData.ytTrending.length > 0 && (
                      <section className="space-y-3">
                        <div className="flex items-center justify-between px-1">
                          <div className="flex items-center gap-2">
                            <YTMusicIcon className="w-4 h-4 opacity-90" />
                            <h2 className="text-base font-semibold text-white/95">Популярное в YT Music</h2>
                          </div>
                          <div className="flex items-center gap-4">
                            <button
                              onClick={() => engine.playTrack(homeData.ytTrending[0], homeData.ytTrending)}
                              className="text-xs font-medium text-white/55 hover:text-white transition cursor-pointer"
                            >
                              Слушать всё
                            </button>
                            <button
                              onClick={() => setView('ytmusic_all')}
                              className="text-xs font-medium text-emerald-300/90 hover:text-emerald-200 transition cursor-pointer"
                            >
                              Весь каталог →
                            </button>
                          </div>
                        </div>
                        <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
                          {homeData.ytTrending.slice(0, 10).map((tr, i) => (
                            <TrackRow
                              key={tr.id}
                              track={tr}
                              index={i}
                              isActive={engine.currentTrack?.id === tr.id}
                              isPlaying={engine.isPlaying}
                              isLoading={engine.isLoading}
                              isLiked={likedIds.has(tr.id)}
                              isOfflineCached={isTrackOffline(tr)}
                              playlists={playlists}
                              onPlay={() => engine.playTrack(tr, homeData.ytTrending)}
                              onToggleLike={handleToggleLike}
                              onAddToQueue={engine.addToQueue}
                              onAddToPlaylist={handleAddToPlaylist}
                              onSelectArtist={openArtistInYTMusic}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Section 2: SoundCloud Vibes */}
                    {homeData?.scVibes && homeData.scVibes.length > 0 && (
                      <section className="space-y-3">
                        <div className="flex items-center gap-2 px-1">
                          <SoundCloudIcon className="w-4 h-4 opacity-90" />
                          <h2 className="text-base font-semibold text-white/95">SoundCloud · Электроника и Фонк</h2>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {homeData.scVibes.slice(0, 4).map((tr) => (
                            <div
                              key={tr.id}
                              onClick={() => engine.playTrack(tr, homeData.scVibes)}
                              className="p-3 rounded-3xl iz-card-glass hover:bg-white/[0.06] transition group cursor-pointer"
                            >
                              <div className="relative aspect-square rounded-2xl overflow-hidden bg-white/[0.05] mb-2.5">
                                <img
                                  src={tr.artwork || '/icon-192.png'}
                                  alt={tr.title}
                                  className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                                />
                                <div className="absolute bottom-2.5 right-2.5 w-9 h-9 rounded-full bg-white text-slate-950 flex items-center justify-center opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition shadow-lg">
                                  <Play className="w-3.5 h-3.5 fill-slate-950 ml-0.5" />
                                </div>
                              </div>
                              <div className="text-xs font-medium text-white/95 truncate">{tr.title}</div>
                              <div className="text-[11px] text-white/45 truncate mt-0.5">{tr.artist}</div>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Section 3: Audius Gems */}
                    {homeData?.audiusGems && homeData.audiusGems.length > 0 && (
                      <section className="space-y-3">
                        <div className="flex items-center gap-2 px-1">
                          <AudiusIcon className="w-4 h-4 opacity-90" />
                          <h2 className="text-base font-semibold text-white/95">Audius · Инди-сцена</h2>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {homeData.audiusGems.slice(0, 4).map((tr) => (
                            <div
                              key={tr.id}
                              onClick={() => engine.playTrack(tr, homeData.audiusGems)}
                              className="p-3 rounded-3xl iz-card-glass hover:bg-white/[0.06] transition group cursor-pointer"
                            >
                              <div className="relative aspect-square rounded-2xl overflow-hidden bg-white/[0.05] mb-2.5">
                                <img
                                  src={tr.artwork || '/icon-192.png'}
                                  alt={tr.title}
                                  className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                                />
                                <div className="absolute bottom-2.5 right-2.5 w-9 h-9 rounded-full bg-white text-slate-950 flex items-center justify-center opacity-0 group-hover:opacity-100 transition shadow-lg">
                                  <Play className="w-3.5 h-3.5 fill-slate-950 ml-0.5" />
                                </div>
                              </div>
                              <div className="text-xs font-medium text-white/95 truncate">{tr.title}</div>
                              <div className="text-[11px] text-white/45 truncate mt-0.5">{tr.artist}</div>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Minimalist Quick Transfer Strip */}
                    {homeData?.quickTransfers && (
                      <section className="space-y-3">
                        <div className="flex items-center justify-between px-1">
                          <h2 className="text-base font-semibold text-white/95">Быстрый перенос</h2>
                          <button
                            onClick={() => setView('transfer')}
                            className="text-xs font-medium text-white/50 hover:text-white transition cursor-pointer"
                          >
                            Студия импорта →
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          {homeData.quickTransfers.map((qt) => (
                            <button
                              key={qt.id}
                              onClick={() => setView('transfer')}
                              className="text-left p-4 rounded-3xl iz-card-glass hover:bg-white/[0.06] transition group cursor-pointer"
                            >
                              <PlatformBadge platform={qt.platform} />
                              <div className="text-xs sm:text-sm font-medium text-white/90 group-hover:text-white mt-2.5 line-clamp-1">
                                {qt.title}
                              </div>
                              <div className="text-[11px] text-white/40 mt-0.5 line-clamp-1">{qt.subtitle}</div>
                            </button>
                          ))}
                        </div>
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

            {/* VIEW: ПО ВАЙБУ (PERSONALIZED RECOMMENDATION WAVE BASED ON ИЗБРАННОЕ) */}
            {view === 'vibe' && (
              <VibeWaveView
                vibeActive={vibeActive}
                vibeLoading={vibeLoading}
                vibeTracks={vibeTracks}
                seedArtists={derivedSeedArtists}
                likedCount={likedTracks.length}
                character={vibeCharacter}
                energy={vibeEnergy}
                focusArtist={vibeFocusArtist}
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                isLoading={engine.isLoading}
                likedIds={likedIds}
                offlineIds={offlineIds}
                playlists={playlists}
                analyserRef={engine.analyserRef}
                onStartOrToggleVibe={handleStartOrToggleVibe}
                onRefreshVibe={launchOrRefreshVibe}
                onLoadMoreVibe={fetchMoreVibeTracks}
                onDislikeCurrent={handleDislikeVibeTrack}
                onPlayWaveTrack={handlePlayWaveTrack}
                onToggleLike={handleToggleLike}
                onAddToQueue={engine.addToQueue}
                onAddToPlaylist={handleAddToPlaylist}
                onSelectArtist={openArtistInYTMusic}
              />
            )}

            {/* VIEW: AUDIOBOOKS ("Аудиокниги") */}
            {view === 'audiobooks' && (
              <AudiobooksView
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                isLoading={engine.isLoading}
                playbackRate={engine.playbackRate}
                sleepRemainingSec={engine.sleepRemainingSec}
                likedIds={likedIds}
                offlineIds={offlineIds}
                fallbackOrder={engine.fallbackOrder}
                onPlayBook={(book, q, startAtSec) => engine.playTrack(book, q, startAtSec)}
                onTogglePlay={engine.togglePlay}
                onSetPlaybackRate={engine.setPlaybackRate}
                onSetSleepTimer={engine.setSleepTimerMinutes}
                onToggleLike={handleToggleLike}
                onImportLocalFiles={handleImportDeviceFiles}
                onToast={pushToast}
              />
            )}

            {/* VIEW: OFFLINE CACHE ("Офлайн-кэш") */}
            {view === 'offline' && (
              <OfflineCacheView
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                likedTracks={likedTracks}
                fallbackOrder={engine.fallbackOrder}
                onPlayTrack={(tr, q) => engine.playTrack(tr, q)}
                onToast={pushToast}
              />
            )}

            {/* VIEW: FULL YT MUSIC CATALOG */}
            {view === 'ytmusic_all' && (
              <YTMusicExplorer
                externalArtistQuery={artistJumpQuery}
                onClearExternalArtist={() => setArtistJumpQuery(null)}
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                isLoading={engine.isLoading}
                likedIds={likedIds}
                playlists={playlists}
                onPlayTrack={(tr, q) => engine.playTrack(tr, q)}
                onShufflePlay={(q) => {
                  if (q.length > 0) {
                    engine.setShuffle(true);
                    const rnd = q[Math.floor(Math.random() * q.length)];
                    engine.playTrack(rnd, q);
                  }
                }}
                onToggleLike={handleToggleLike}
                onAddToQueue={engine.addToQueue}
                onAddToPlaylist={handleAddToPlaylist}
                onSaveAsPlaylist={handleSaveSelectionAsPlaylist}
              />
            )}

            {/* VIEW: LOCAL DEVICE TRACKS ("Треки на устройстве") */}
            {view === 'local' && (
              <DeviceTracksView
                tracks={localTracks}
                importing={localImporting}
                importProgress={localImportProgress}
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                isLoading={engine.isLoading}
                likedIds={likedIds}
                playlists={playlists}
                onImportFiles={handleImportDeviceFiles}
                onPlayTrack={(tr, q) => engine.playTrack(tr, q)}
                onShufflePlay={(q) => {
                  if (q.length > 0) {
                    engine.setShuffle(true);
                    const rnd = q[Math.floor(Math.random() * q.length)];
                    engine.playTrack(rnd, q);
                  }
                }}
                onToggleLike={handleToggleLike}
                onAddToQueue={engine.addToQueue}
                onAddToPlaylist={handleAddToPlaylist}
                onDeleteLocalTrack={handleDeleteLocalTrack}
                onClearAllLocalTracks={handleClearAllLocalTracks}
                onUpdateLocalTrack={handleUpdateLocalTrack}
                onSelectArtist={openArtistInYTMusic}
              />
            )}

            {/* VIEW: MULTI-SOURCE SEARCH */}
            {view === 'search' && (
              <div className="max-w-4xl mx-auto space-y-6 pb-8">
                <div className="space-y-3">
                  <h1 className="text-xl font-semibold text-white">Поиск</h1>
                  <div className="flex flex-wrap gap-1.5">
                    {SEARCH_CHIPS.map((chip) => (
                      <button
                        key={chip}
                        onClick={() => {
                          setSearchQuery(chip);
                          executeSearch(chip, searchSource);
                        }}
                        className="px-3 py-1 rounded-full text-xs font-medium iz-glass-pill hover:bg-white/[0.1] text-white/70 hover:text-white transition cursor-pointer"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>

                  {/* Minimalist Source Segmented Pills */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {[
                      { id: 'all' as const, label: 'Все' },
                      { id: 'local' as const, label: `На устройстве · ${localTracks.length}` },
                      { id: 'ytmusic' as const, label: `YT Music · ${searchCounts.ytmusic}` },
                      { id: 'soundcloud' as const, label: `SoundCloud · ${searchCounts.soundcloud}` },
                      { id: 'audius' as const, label: `Audius · ${searchCounts.audius}` },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        onClick={() => {
                          setSearchSource(tab.id);
                          if (searchQuery.trim()) executeSearch(searchQuery, tab.id);
                        }}
                        className={`px-3.5 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                          searchSource === tab.id
                            ? 'bg-white/[0.14] border-white/25 text-white'
                            : 'bg-white/[0.03] border-white/[0.06] text-white/50 hover:text-white/90'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {searching ? (
                  <div className="py-16 flex flex-col items-center gap-2.5 text-white/45">
                    <Loader2 className="w-5 h-5 text-white/70 animate-spin" />
                    <span className="text-xs">Поиск...</span>
                  </div>
                ) : searchResults.length > 0 ? (
                  <div className="space-y-4">
                    <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
                      {searchResults.map((tr, idx) => (
                        <TrackRow
                          key={`${tr.id}-${idx}`}
                          track={tr}
                          index={idx}
                          isActive={engine.currentTrack?.id === tr.id}
                          isPlaying={engine.isPlaying}
                          isLoading={engine.isLoading}
                          isLiked={likedIds.has(tr.id)}
                          isOfflineCached={isTrackOffline(tr)}
                          playlists={playlists}
                          onPlay={() => engine.playTrack(tr, searchResults)}
                          onToggleLike={handleToggleLike}
                          onAddToQueue={engine.addToQueue}
                          onAddToPlaylist={handleAddToPlaylist}
                          onSelectArtist={openArtistInYTMusic}
                        />
                      ))}
                    </div>

                    {searchNextPage && (searchSource === 'all' || searchSource === 'ytmusic') && (
                      <div className="flex justify-center pt-1">
                        <button
                          onClick={loadMoreSearchTracks}
                          disabled={loadingMoreSearch}
                          className="px-5 py-2.5 rounded-full iz-glass-pill hover:bg-white/[0.1] text-xs font-medium text-white/85 flex items-center gap-2 transition cursor-pointer disabled:opacity-50"
                        >
                          {loadingMoreSearch ? (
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
                ) : (
                  <div className="py-16 text-center text-white/40 text-sm">
                    Введите запрос или выберите тег выше
                  </div>
                )}
              </div>
            )}

            {/* VIEW: PLAYLIST TRANSFER STUDIO */}
            {view === 'transfer' && (
              <TransferStudio
                quickPresets={homeData?.quickTransfers || []}
                onToast={pushToast}
                onCompleted={async (pl, autoPlay) => {
                  await loadLibrary();
                  if (autoPlay) {
                    setActivePlaylistId(pl.id);
                    setView('playlist');
                    if (pl.tracks.length > 0) {
                      engine.playTrack(pl.tracks[0], pl.tracks);
                    }
                  }
                }}
              />
            )}

            {/* VIEW: LIBRARY */}
            {view === 'library' && (
              <div className="max-w-5xl mx-auto space-y-8 pb-8">
                <div className="flex items-center justify-between">
                  <h1 className="text-xl font-semibold text-white">Медиатека</h1>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setNewPlOpen(true)}
                      className="px-4 py-1.5 rounded-full iz-glass-pill hover:bg-white/10 text-xs font-medium text-white/85 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Создать</span>
                    </button>
                    <button
                      onClick={() => setView('transfer')}
                      className="px-4 py-1.5 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      <span>Импорт</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                  <div
                    onClick={() => setView('liked')}
                    className="p-5 rounded-3xl iz-card-glass hover:bg-white/[0.06] flex flex-col justify-between cursor-pointer transition"
                  >
                    <Heart className="w-6 h-6 text-emerald-300 fill-emerald-300" />
                    <div className="mt-8">
                      <div className="text-sm font-semibold text-white">Избранное</div>
                      <div className="text-xs text-white/45 mt-0.5">{likedTracks.length} треков</div>
                    </div>
                  </div>

                  <div
                    onClick={() => setView('local')}
                    className="p-5 rounded-3xl iz-card-glass hover:bg-white/[0.06] flex flex-col justify-between cursor-pointer transition"
                  >
                    <LocalDeviceIcon className="w-6 h-6" />
                    <div className="mt-8">
                      <div className="text-sm font-semibold text-white">Треки на устройстве</div>
                      <div className="text-xs text-white/45 mt-0.5">{localTracks.length} файлов</div>
                    </div>
                  </div>

                  <div
                    onClick={() => setView('offline')}
                    className="p-5 rounded-3xl iz-card-glass hover:bg-white/[0.06] flex flex-col justify-between cursor-pointer transition"
                  >
                    <CloudOff className="w-6 h-6 text-emerald-300" />
                    <div className="mt-8">
                      <div className="text-sm font-semibold text-white">Офлайн-кэш</div>
                      <div className="text-xs text-white/45 mt-0.5">{offlineCount} песен без сети</div>
                    </div>
                  </div>

                  <div
                    onClick={() => setView('audiobooks')}
                    className="p-5 rounded-3xl iz-card-glass hover:bg-white/[0.06] flex flex-col justify-between cursor-pointer transition"
                  >
                    <BookOpen className="w-6 h-6 text-sky-300" />
                    <div className="mt-8">
                      <div className="text-sm font-semibold text-white">Аудиокниги</div>
                      <div className="text-xs text-white/45 mt-0.5">Книги · Закладки · Сон</div>
                    </div>
                  </div>

                  {playlists.map((pl) => (
                    <div
                      key={pl.id}
                      onClick={() => {
                        setActivePlaylistId(pl.id);
                        setView('playlist');
                      }}
                      className="p-3 rounded-3xl iz-card-glass hover:bg-white/[0.06] transition group cursor-pointer flex flex-col"
                    >
                      <div className="aspect-square rounded-2xl overflow-hidden bg-white/[0.05] mb-2.5 relative">
                        {pl.cover ? (
                          <img src={pl.cover} alt={pl.name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full bg-white/10" />
                        )}
                      </div>
                      <div className="text-xs sm:text-sm font-medium text-white/95 truncate group-hover:text-white">
                        {pl.name}
                      </div>
                      <div className="flex items-center justify-between mt-2">
                        <PlatformBadge platform={pl.originPlatform} />
                        <span className="text-[11px] font-mono-num text-white/40">{pl.trackCount}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="p-4 rounded-3xl iz-card-glass flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-white flex items-center gap-2">
                      <span>Обновления и приложения IZNOFY</span>
                      <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] font-mono-num text-white/75">
                        v{updateInfo?.currentVersion || '7.5.1'}
                      </span>
                    </div>
                    <div className="text-xs text-white/55 mt-1">
                      {updateInfo?.hasUpdate
                        ? `На GitHub доступна новая версия v${updateInfo.latestVersion}!`
                        : updateInfo?.checkedOk
                          ? `Установлена актуальная версия (GitHub: v${updateInfo.latestVersion})`
                          : 'Прямое скачивание обновлений из GitHub Releases'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      onClick={() => checkAppUpdate(true)}
                      disabled={checkingUpdate}
                      className="px-3.5 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs font-medium text-white/85 flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-emerald-300 ${checkingUpdate ? 'animate-spin' : ''}`} />
                      <span>Проверить</span>
                    </button>
                    {updateInfo?.canSelfInstall && updateInfo?.hasUpdate && (
                      <button
                        onClick={handleInstallWindowsUpdate}
                        disabled={installingUpdate}
                        className="px-4 py-2 rounded-full bg-emerald-400 text-slate-950 hover:bg-emerald-300 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{installingUpdate ? 'Скачивание...' : 'Установить обновление'}</span>
                      </button>
                    )}
                    <a
                      href={updateInfo?.windowsUrl || 'https://github.com/iznorabotyaga-debug/iznofy/releases/latest/download/IZNOFY-Windows-Setup.exe'}
                      download="IZNOFY-Windows-Setup.exe"
                      className="px-4 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs font-medium text-white flex items-center gap-1.5 transition"
                    >
                      <Download className="w-3.5 h-3.5 text-sky-300" />
                      <span>
                        Windows .EXE
                        {updateInfo?.windowsSize ? ` (${formatBytes(updateInfo.windowsSize)})` : ''}
                      </span>
                    </a>
                    <a
                      href={updateInfo?.androidUrl || 'https://github.com/iznorabotyaga-debug/iznofy/releases/latest/download/IZNOFY-Android.apk'}
                      download="IZNOFY-Android.apk"
                      className="px-4 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs font-medium text-white flex items-center gap-1.5 transition"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-300" />
                      <span>
                        Android .APK
                        {updateInfo?.androidSize ? ` (${formatBytes(updateInfo.androidSize)})` : ''}
                      </span>
                    </a>
                  </div>
                </div>

                {historyTracks.length > 0 && (
                  <section className="space-y-3">
                    <h2 className="text-sm font-semibold text-white/85 flex items-center gap-2 px-1">
                      <History className="w-4 h-4 text-white/50" />
                      <span>История</span>
                    </h2>
                    <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
                      {historyTracks.slice(0, 8).map((tr, i) => (
                        <TrackRow
                          key={`hist-${tr.id}-${i}`}
                          track={tr}
                          index={i}
                          isActive={engine.currentTrack?.id === tr.id}
                          isPlaying={engine.isPlaying}
                          isLoading={engine.isLoading}
                          isLiked={likedIds.has(tr.id)}
                          isOfflineCached={isTrackOffline(tr)}
                          playlists={playlists}
                          onPlay={() => engine.playTrack(tr, historyTracks)}
                          onToggleLike={handleToggleLike}
                          onAddToQueue={engine.addToQueue}
                          onAddToPlaylist={handleAddToPlaylist}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* VIEW: LIKED TRACKS */}
            {view === 'liked' && (
              <div className="max-w-4xl mx-auto space-y-6 pb-8">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-6 rounded-3xl iz-card-glass">
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 rounded-2xl iz-glass-pill flex items-center justify-center text-emerald-300">
                      <Heart className="w-6 h-6 fill-emerald-300" />
                    </div>
                    <div>
                      <h1 className="text-xl font-semibold text-white">Избранное</h1>
                      <p className="text-xs text-white/45 mt-0.5">{likedTracks.length} треков</p>
                    </div>
                  </div>
                  {likedTracks.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => launchOrRefreshVibe({ character: 'balance', autoPlay: true, openTab: true })}
                        className="px-4 py-2 rounded-full iz-glass-pill hover:bg-emerald-400/20 border border-emerald-300/30 text-emerald-200 font-semibold text-xs sm:text-sm flex items-center gap-2 transition cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
                        <span>По вайбу</span>
                      </button>
                      <button
                        onClick={() => handleDownloadTracksOffline(likedTracks, 'Избранное')}
                        disabled={batchOfflineDownloading}
                        className="px-4 py-2 rounded-full iz-glass-pill hover:bg-white/10 text-white/85 font-medium text-xs sm:text-sm flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-300" />
                        <span>Скачать офлайн</span>
                      </button>
                      <button
                        onClick={() => engine.playTrack(likedTracks[0], likedTracks)}
                        className="px-5 py-2 rounded-full bg-white text-slate-950 font-semibold text-xs sm:text-sm flex items-center gap-2 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-slate-950" />
                        <span>Слушать</span>
                      </button>
                    </div>
                  )}
                </div>

                {likedTracks.length === 0 ? (
                  <div className="py-16 text-center text-white/40 text-sm">
                    Отмечайте любимые треки сердечком, чтобы они появлялись здесь
                  </div>
                ) : (
                  <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
                    {likedTracks.map((tr, i) => (
                      <TrackRow
                        key={tr.id}
                        track={tr}
                        index={i}
                        isActive={engine.currentTrack?.id === tr.id}
                        isPlaying={engine.isPlaying}
                        isLoading={engine.isLoading}
                        isLiked={true}
                        isOfflineCached={isTrackOffline(tr)}
                        playlists={playlists}
                        onPlay={() => engine.playTrack(tr, likedTracks)}
                        onToggleLike={handleToggleLike}
                        onAddToQueue={engine.addToQueue}
                        onAddToPlaylist={handleAddToPlaylist}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* VIEW: SINGLE PLAYLIST */}
            {view === 'playlist' && activePlaylist && (
              <div className="max-w-4xl mx-auto space-y-6 pb-8">
                <div className="p-6 sm:p-7 rounded-3xl iz-card-glass flex flex-col sm:flex-row items-start sm:items-center gap-6">
                  <div className="w-28 h-28 sm:w-36 sm:h-36 rounded-2xl overflow-hidden bg-white/[0.05] border border-white/10 shrink-0 shadow-xl">
                    {activePlaylist.cover ? (
                      <img src={activePlaylist.cover} alt={activePlaylist.name} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-white/10" />
                    )}
                  </div>

                  <div className="space-y-2.5 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <PlatformBadge platform={activePlaylist.originPlatform} />
                      <span className="text-xs text-white/45 font-mono-num">
                        {activePlaylist.tracks.length} треков
                      </span>
                    </div>
                    <h1 className="text-xl sm:text-2xl font-semibold text-white truncate">
                      {activePlaylist.name}
                    </h1>
                    {activePlaylist.description && (
                      <p className="text-xs text-white/45">{activePlaylist.description}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        onClick={() => {
                          if (activePlaylist.tracks.length > 0) {
                            engine.playTrack(activePlaylist.tracks[0], activePlaylist.tracks);
                          }
                        }}
                        disabled={activePlaylist.tracks.length === 0}
                        className="px-5 py-2 rounded-full bg-white text-slate-950 font-semibold text-xs sm:text-sm flex items-center gap-2 hover:bg-white/90 transition cursor-pointer disabled:opacity-40"
                      >
                        <Play className="w-3.5 h-3.5 fill-slate-950" />
                        <span>Слушать</span>
                      </button>

                      <button
                        onClick={() => {
                          if (activePlaylist.tracks.length > 0) {
                            engine.setShuffle(true);
                            const rnd =
                              activePlaylist.tracks[Math.floor(Math.random() * activePlaylist.tracks.length)];
                            engine.playTrack(rnd, activePlaylist.tracks);
                          }
                        }}
                        disabled={activePlaylist.tracks.length === 0}
                        className="px-4 py-2 rounded-full iz-glass-pill hover:bg-white/10 text-white/85 font-medium text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        <span>Перемешать</span>
                      </button>

                      <button
                        onClick={async () => {
                          try {
                            const code = await publishSharedPlaylist(
                              activePlaylist,
                              accountVault?.profile || null
                            );
                            try {
                              await navigator.clipboard.writeText(code);
                            } catch {
                              // ignore clipboard fallback
                            }
                            pushToast(`Код плейлиста ${code} скопирован — отправьте другу!`, 'success');
                          } catch {
                            pushToast('Не удалось создать код шеринга', 'warn');
                          }
                        }}
                        className="px-3.5 py-2 rounded-full iz-glass-pill hover:bg-emerald-400/15 text-emerald-200 font-medium text-xs flex items-center gap-1.5 cursor-pointer"
                        title="Создать код IZP-... для отправки плейлиста другу"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Поделиться</span>
                      </button>

                      <button
                        onClick={() =>
                          handleDownloadTracksOffline(activePlaylist.tracks, activePlaylist.name)
                        }
                        disabled={batchOfflineDownloading || activePlaylist.tracks.length === 0}
                        className="px-3.5 py-2 rounded-full iz-glass-pill hover:bg-white/10 text-emerald-200 font-medium text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                        title="Скачать весь плейлист для прослушивания без интернета"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Офлайн</span>
                      </button>

                      <button
                        onClick={() => exportPlaylistM3U(activePlaylist)}
                        className="px-3.5 py-2 rounded-full iz-glass-pill hover:bg-white/10 text-white/70 font-medium text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>.M3U</span>
                      </button>

                      <button
                        onClick={() => handleDeletePlaylist(activePlaylist)}
                        className="p-2 rounded-full iz-glass-pill hover:bg-rose-500/20 text-white/50 hover:text-rose-300 transition cursor-pointer"
                        title="Удалить плейлист"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {activePlaylist.tracks.length === 0 ? (
                  <div className="py-12 text-center text-white/40 text-sm">
                    Плейлист пока пуст — добавьте треки через поиск
                  </div>
                ) : (
                  <div className="iz-card-glass rounded-3xl p-2 space-y-0.5">
                    {activePlaylist.tracks.map((tr, idx) => (
                      <TrackRow
                        key={`${tr.id}-${idx}`}
                        track={tr}
                        index={idx}
                        isActive={engine.currentTrack?.id === tr.id}
                        isPlaying={engine.isPlaying}
                        isLoading={engine.isLoading}
                        isLiked={likedIds.has(tr.id)}
                        isOfflineCached={isTrackOffline(tr)}
                        playlists={playlists}
                        onPlay={() => engine.playTrack(tr, activePlaylist.tracks)}
                        onToggleLike={handleToggleLike}
                        onAddToQueue={engine.addToQueue}
                        onAddToPlaylist={handleAddToPlaylist}
                        onRemoveFromPlaylist={(tid) => handleRemoveFromPlaylist(activePlaylist.id, tid)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* VIEW: CLOUD ACCOUNT, STATS & FRIEND SHARING */}
            {view === 'account' && (
              <AccountHubView
                session={accountSession}
                vault={accountVault}
                savedSessions={savedSessions}
                syncStatus={syncStatus}
                playlists={playlists}
                likedTracks={likedTracks}
                likedIds={likedIds}
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                isLoading={engine.isLoading}
                onRegister={handleRegisterAccount}
                onLogin={handleLoginAccount}
                onSwitchSession={handleSwitchSavedSession}
                onRemoveSavedSession={(u) => {
                  removeSavedSession(u);
                  setSavedSessions(getSavedSessions());
                  pushToast(`Аккаунт @${u} убран с этого устройства`, 'info');
                }}
                onLogout={handleLogoutAccount}
                onManualSync={handleManualSync}
                onForcePullFromCloud={handleForcePullFromCloud}
                onUpdateProfile={handleUpdateProfile}
                onSaveFriend={handleSaveFriend}
                onRemoveFriend={handleRemoveFriend}
                onImportSharedPlaylist={async (pl, authorHandle) => {
                  const title = authorHandle ? `${pl.name} (от @${authorHandle})` : pl.name;
                  await handleSaveSelectionAsPlaylist(title, pl.tracks || []);
                }}
                onPlayTrack={engine.playTrack}
                onToggleLike={handleToggleLike}
                onAddToQueue={engine.addToQueue}
                onAddToPlaylist={handleAddToPlaylist}
                onLaunchVibe={(artist) => {
                  const clean = (artist || '').trim();
                  setVibeFocusArtist(clean);
                  launchOrRefreshVibe({ focusArtist: clean, autoPlay: true, openTab: true });
                }}
                onOpenArtist={openArtistInYTMusic}
                pushToast={pushToast}
              />
            )}
          </div>
        </main>

        {/* Collapsible Desktop Right Glass Inspector */}
        {inspectorOpen && (
          <div className="hidden lg:block h-full">
            <RightDrawer
              currentTrack={engine.currentTrack}
              streamInfo={engine.streamInfo}
              alternatives={engine.alternatives}
              isPlaying={engine.isPlaying}
              currentTime={engine.currentTime}
              duration={engine.duration}
              analyserRef={engine.analyserRef}
              queue={engine.queue}
              queueIndex={engine.queueIndex}
              fallbackOrder={engine.fallbackOrder}
              eqPresetId={engine.eqPresetId}
              eqGains={engine.eqGains}
              initialTab={inspectorTab}
              onSeek={engine.seek}
              onSwitchSource={engine.switchSource}
              onSetFallbackOrder={engine.setFallbackOrder}
              onPlayQueueIndex={(tr) => engine.playTrack(tr, engine.queue)}
              onRemoveQueueIndex={engine.removeFromQueue}
              onApplyPreset={engine.applyEqPreset}
              onChangeBand={engine.setBandGain}
              onClose={() => setInspectorOpen(false)}
            />
          </div>
        )}

        {/* Mobile Right Glass Inspector Overlay */}
        {inspectorOpen && (
          <div className="fixed inset-0 z-50 lg:hidden bg-black/55 backdrop-blur-md flex justify-end p-2">
            <RightDrawer
              currentTrack={engine.currentTrack}
              streamInfo={engine.streamInfo}
              alternatives={engine.alternatives}
              isPlaying={engine.isPlaying}
              currentTime={engine.currentTime}
              duration={engine.duration}
              analyserRef={engine.analyserRef}
              queue={engine.queue}
              queueIndex={engine.queueIndex}
              fallbackOrder={engine.fallbackOrder}
              eqPresetId={engine.eqPresetId}
              eqGains={engine.eqGains}
              initialTab={inspectorTab}
              onSeek={engine.seek}
              onSwitchSource={engine.switchSource}
              onSetFallbackOrder={engine.setFallbackOrder}
              onPlayQueueIndex={(tr) => engine.playTrack(tr, engine.queue)}
              onRemoveQueueIndex={engine.removeFromQueue}
              onApplyPreset={engine.applyEqPreset}
              onChangeBand={engine.setBandGain}
              onClose={() => setInspectorOpen(false)}
            />
          </div>
        )}
      </div>

      {/* Floating Translucent Player Dock */}
      <PlayerBar
        currentTrack={engine.currentTrack}
        streamInfo={engine.streamInfo}
        isPlaying={engine.isPlaying}
        isLoading={engine.isLoading}
        currentTime={engine.currentTime}
        duration={engine.duration}
        volume={engine.volume}
        isMuted={engine.isMuted}
        shuffle={engine.shuffle}
        repeat={engine.repeat}
        isLiked={engine.currentTrack ? likedIds.has(engine.currentTrack.id) : false}
        inspectorOpen={inspectorOpen}
        playbackRate={engine.playbackRate}
        analyserRef={engine.analyserRef}
        onTogglePlay={engine.togglePlay}
        onPrev={engine.playPrev}
        onNext={engine.playNext}
        onSeek={engine.seek}
        onVolume={engine.setVolume}
        onToggleMute={engine.toggleMute}
        onToggleShuffle={() => engine.setShuffle((s) => !s)}
        onCycleRepeat={() =>
          engine.setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))
        }
        onToggleLike={handleToggleLike}
        onSwitchSource={engine.switchSource}
        onSetPlaybackRate={engine.setPlaybackRate}
        onOpenInspectorTab={openInspectorWithTab}
      />
    </div>
  );
};
