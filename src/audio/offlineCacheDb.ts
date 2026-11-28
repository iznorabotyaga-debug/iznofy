import { AudioSource, LyricsResponse, OnlineAudioSource, ResolvedStreamInfo, Track } from '../types';

const DB_NAME = 'iznofy_offline_cache_v1';
const DB_VERSION = 1;
const STORE_SONGS = 'songs';
const STORE_LYRICS = 'lyrics';
const SETTINGS_KEY = 'iznofy_offline_settings_v1';

export interface OfflineCacheSettings {
  autoCache: boolean;
  /** 0 = без лимита, иначе байты (512 MB / 1 GB / 2 GB / 5 GB) */
  maxBytes: number;
}

export interface OfflineSongRecord {
  id: string;
  sig: string; // normalized artist::title
  track: Track;
  blob: Blob;
  mime: string;
  container: 'fmp4' | 'mp3';
  bitrate: number;
  duration: number;
  sizeBytes: number;
  artworkDataUrl: string;
  pinned: boolean;
  cachedAt: number;
  lastPlayedAt: number;
}

export interface OfflineCacheStats {
  count: number;
  pinnedCount: number;
  totalBytes: number;
  ids: Set<string>;
  sigs: Set<string>;
}

const DEFAULT_SETTINGS: OfflineCacheSettings = {
  autoCache: true,
  maxBytes: 1024 * 1024 * 1024, // 1 GB по умолчанию
};

export function makeTrackSig(artist: string, title: string): string {
  const norm = (s: string) =>
    (s || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[^а-яa-z0-9]+/g, ' ')
      .trim();
  return `${norm(artist)}::${norm(title)}`;
}

export function getOfflineSettings(): OfflineCacheSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const p = JSON.parse(raw);
    return {
      autoCache: p.autoCache !== false,
      maxBytes: typeof p.maxBytes === 'number' && p.maxBytes >= 0 ? p.maxBytes : DEFAULT_SETTINGS.maxBytes,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveOfflineSettings(next: OfflineCacheSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('iznofy-offline-cache-changed'));
  } catch {
    // ignore
  }
}

function notifyCacheChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent('iznofy-offline-cache-changed'));
  } catch {
    // ignore
  }
}

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SONGS)) {
        const s = db.createObjectStore(STORE_SONGS, { keyPath: 'id' });
        s.createIndex('sig', 'sig', { unique: false });
        s.createIndex('lastPlayedAt', 'lastPlayedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_LYRICS)) {
        db.createObjectStore(STORE_LYRICS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
  });
}

async function fetchArtworkDataUrl(url: string): Promise<string> {
  if (!url) return '';
  if (url.startsWith('data:')) return url;
  try {
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(url, { signal: ctrl.signal });
    window.clearTimeout(t);
    if (!resp.ok) return '';
    const blob = await resp.blob();
    if (blob.size < 256 || blob.size > 3_000_000) return '';
    const objUrl = URL.createObjectURL(blob);
    return await new Promise<string>((resolve) => {
      const img = new Image();
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(objUrl);
        resolve('');
      }, 2200);
      img.onload = () => {
        window.clearTimeout(timer);
        try {
          const size = 180;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            URL.revokeObjectURL(objUrl);
            resolve('');
            return;
          }
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          URL.revokeObjectURL(objUrl);
          resolve(dataUrl);
        } catch {
          URL.revokeObjectURL(objUrl);
          resolve('');
        }
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        URL.revokeObjectURL(objUrl);
        resolve('');
      };
      img.src = objUrl;
    });
  } catch {
    return '';
  }
}

export async function getOfflineSong(trackOrId: Track | string): Promise<OfflineSongRecord | null> {
  try {
    const db = await openCacheDb();
    const id = typeof trackOrId === 'string' ? trackOrId : trackOrId.id;
    const sig =
      typeof trackOrId === 'string' ? '' : makeTrackSig(trackOrId.artist, trackOrId.title);

    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_SONGS, 'readonly');
      const store = tx.objectStore(STORE_SONGS);
      const r1 = store.get(id);
      r1.onsuccess = () => {
        if (r1.result) {
          resolve(r1.result as OfflineSongRecord);
          return;
        }
        if (!sig || sig === '::') {
          resolve(null);
          return;
        }
        const idx = store.index('sig');
        const r2 = idx.get(sig);
        r2.onsuccess = () => resolve((r2.result as OfflineSongRecord) || null);
        r2.onerror = () => resolve(null);
      };
      r1.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function touchOfflineSongPlayed(id: string): Promise<void> {
  try {
    const db = await openCacheDb();
    const tx = db.transaction(STORE_SONGS, 'readwrite');
    const store = tx.objectStore(STORE_SONGS);
    const req = store.get(id);
    req.onsuccess = () => {
      const rec = req.result as OfflineSongRecord | undefined;
      if (rec) {
        rec.lastPlayedAt = Date.now();
        store.put(rec);
      }
    };
  } catch {
    // ignore
  }
}

export async function getAllOfflineSongs(): Promise<OfflineSongRecord[]> {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_SONGS, 'readonly');
      const req = tx.objectStore(STORE_SONGS).getAll();
      req.onsuccess = () => {
        const list = (req.result as OfflineSongRecord[]) || [];
        list.sort((a, b) => (b.cachedAt || 0) - (a.cachedAt || 0));
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function getOfflineCacheStats(): Promise<OfflineCacheStats> {
  const list = await getAllOfflineSongs();
  const ids = new Set<string>();
  const sigs = new Set<string>();
  let totalBytes = 0;
  let pinnedCount = 0;
  for (const r of list) {
    ids.add(r.id);
    if (r.sig) sigs.add(r.sig);
    totalBytes += r.sizeBytes || r.blob?.size || 0;
    if (r.pinned) pinnedCount++;
  }
  return { count: list.length, pinnedCount, totalBytes, ids, sigs };
}

async function enforceCacheQuota(db: IDBDatabase, maxBytes: number, keepId: string): Promise<void> {
  if (!maxBytes || maxBytes <= 0) return;
  const all = await new Promise<OfflineSongRecord[]>((resolve) => {
    const tx = db.transaction(STORE_SONGS, 'readonly');
    const req = tx.objectStore(STORE_SONGS).getAll();
    req.onsuccess = () => resolve((req.result as OfflineSongRecord[]) || []);
    req.onerror = () => resolve([]);
  });
  let total = all.reduce((acc, r) => acc + (r.sizeBytes || 0), 0);
  if (total <= maxBytes) return;

  // Evict oldest unpinned first, then oldest pinned (never evict keepId)
  const sorted = all
    .filter((r) => r.id !== keepId)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? 1 : -1;
      return (a.lastPlayedAt || a.cachedAt) - (b.lastPlayedAt || b.cachedAt);
    });

  const toDelete: string[] = [];
  for (const cand of sorted) {
    if (total <= maxBytes) break;
    total -= cand.sizeBytes || 0;
    toDelete.push(cand.id);
  }
  if (toDelete.length > 0) {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_SONGS, 'readwrite');
      const store = tx.objectStore(STORE_SONGS);
      for (const did of toDelete) store.delete(did);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }
}

export async function saveOfflineSong(
  track: Track,
  blob: Blob,
  opts: {
    mime?: string;
    container?: 'fmp4' | 'mp3';
    bitrate?: number;
    duration?: number;
    artworkUrl?: string;
    pinned?: boolean;
  } = {}
): Promise<boolean> {
  if (!track?.id || !blob || blob.size < 4096) return false;
  try {
    const existing = await getOfflineSong(track);
    const artworkDataUrl =
      existing?.artworkDataUrl ||
      (await fetchArtworkDataUrl(opts.artworkUrl || track.artwork || ''));

    const settings = getOfflineSettings();
    const db = await openCacheDb();
    const now = Date.now();
    const rec: OfflineSongRecord = {
      id: track.id,
      sig: makeTrackSig(track.artist, track.title),
      track: {
        ...track,
        artwork: artworkDataUrl || track.artwork,
        duration: opts.duration || track.duration || 0,
      },
      blob,
      mime: opts.mime || blob.type || 'audio/mpeg',
      container: opts.container === 'fmp4' ? 'fmp4' : 'mp3',
      bitrate: opts.bitrate || 320,
      duration: opts.duration || track.duration || 0,
      sizeBytes: blob.size,
      artworkDataUrl,
      pinned: Boolean(opts.pinned || existing?.pinned),
      cachedAt: existing?.cachedAt || now,
      lastPlayedAt: now,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SONGS, 'readwrite');
      tx.objectStore(STORE_SONGS).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    await enforceCacheQuota(db, settings.maxBytes, track.id);
    notifyCacheChanged();
    return true;
  } catch {
    return false;
  }
}

export async function removeOfflineSong(trackOrId: Track | string): Promise<void> {
  try {
    const db = await openCacheDb();
    const id = typeof trackOrId === 'string' ? trackOrId : trackOrId.id;
    const sig =
      typeof trackOrId === 'string' ? '' : makeTrackSig(trackOrId.artist, trackOrId.title);
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_SONGS, 'readwrite');
      const store = tx.objectStore(STORE_SONGS);
      store.delete(id);
      if (sig && sig !== '::') {
        const idx = store.index('sig');
        const req = idx.getAllKeys(sig);
        req.onsuccess = () => {
          for (const k of req.result || []) store.delete(k);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    notifyCacheChanged();
  } catch {
    // ignore
  }
}

export async function clearOfflineCache(): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_SONGS, STORE_LYRICS], 'readwrite');
      tx.objectStore(STORE_SONGS).clear();
      tx.objectStore(STORE_LYRICS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    notifyCacheChanged();
  } catch {
    // ignore
  }
}

// Offline Lyrics Cache
export async function saveOfflineLyrics(artist: string, title: string, lyrics: LyricsResponse): Promise<void> {
  const key = makeTrackSig(artist, title);
  if (!key || key === '::' || !lyrics) return;
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_LYRICS, 'readwrite');
      tx.objectStore(STORE_LYRICS).put({ key, lyrics, savedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getOfflineLyrics(artist: string, title: string): Promise<LyricsResponse | null> {
  const key = makeTrackSig(artist, title);
  if (!key || key === '::') return null;
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_LYRICS, 'readonly');
      const req = tx.objectStore(STORE_LYRICS).get(key);
      req.onsuccess = () => resolve(req.result?.lyrics || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

const inflightDownloads = new Map<string, Promise<boolean>>();

/**
 * Download & pin a track (audio + lyrics + cover) into persistent IndexedDB offline cache
 * without interrupting current playback.
 */
export function downloadTrackToOfflineCache(
  track: Track,
  fallbackOrder: AudioSource[] = ['ytmusic', 'soundcloud', 'audius'],
  signal?: AbortSignal
): Promise<boolean> {
  if (!track?.id || track.source === 'local') return Promise.resolve(true);
  const existingPromise = inflightDownloads.get(track.id);
  if (existingPromise) return existingPromise;

  const job = (async (): Promise<boolean> => {
    try {
      const already = await getOfflineSong(track);
      if (already && already.blob && already.blob.size > 4096) {
        if (!already.pinned) {
          await saveOfflineSong(track, already.blob, {
            mime: already.mime,
            container: already.container,
            bitrate: already.bitrate,
            duration: already.duration,
            artworkUrl: track.artwork,
            pinned: true,
          });
        }
        return true;
      }

      const onlineOrder = fallbackOrder.filter((s): s is OnlineAudioSource => s !== 'local');
      const fetchAudioWithRetry = async (skipTurbo: boolean): Promise<{ info: ResolvedStreamInfo; blob: Blob } | null> => {
        const res = await fetch('/api/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            id: track.id,
            title: track.title,
            artist: track.artist,
            duration: track.duration || 0,
            source: track.source,
            kind: track.kind || 'track',
            preferredSource: skipTurbo ? undefined : track.source,
            sourceId: track.sourceId,
            fallbackOrder: onlineOrder.length ? onlineOrder : ['ytmusic', 'soundcloud', 'audius'],
            skipTurbo,
          }),
        });
        if (!res.ok) return null;
        const info = (await res.json()) as ResolvedStreamInfo;
        if (!info?.streamUrl) return null;

        const audioResp = await fetch(info.streamUrl, { signal });
        if (!audioResp.ok) return null;
        const blob = await audioResp.blob();
        if (!blob || blob.size < 4096) return null;
        return { info, blob };
      };

      const fetched = (await fetchAudioWithRetry(false)) || (await fetchAudioWithRetry(true));
      if (!fetched) return false;
      const { info, blob } = fetched;

      // Also prefetch & cache lyrics in background
      fetch(
        `/api/lyrics?artist=${encodeURIComponent(info.matchedArtist || track.artist)}&title=${encodeURIComponent(info.matchedTitle || track.title)}&duration=${Math.round(info.duration || track.duration || 0)}`
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((lyr: LyricsResponse | null) => {
          if (lyr && (lyr.plainText || lyr.lines?.length)) {
            saveOfflineLyrics(track.artist, track.title, lyr);
          }
        })
        .catch(() => {});

      const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
      const headStr = new TextDecoder('latin1').decode(head);
      const isFmp4 =
        info.container === 'fmp4' || headStr.includes('ftypdash') || headStr.includes('ftypiso5');

      return await saveOfflineSong(track, blob, {
        mime: info.mime || blob.type || (isFmp4 ? 'audio/mp4' : 'audio/mpeg'),
        container: isFmp4 ? 'fmp4' : 'mp3',
        bitrate: info.bitrate || 320,
        duration: info.duration || track.duration || 0,
        artworkUrl: info.artwork || track.artwork,
        pinned: true,
      });
    } catch {
      return false;
    } finally {
      inflightDownloads.delete(track.id);
    }
  })();

  inflightDownloads.set(track.id, job);
  return job;
}
