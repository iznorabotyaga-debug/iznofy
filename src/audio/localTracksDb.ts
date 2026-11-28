import { Track } from '../types';

const DB_NAME = 'iznofy_device_tracks_v1';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

export interface StoredLocalTrackRecord {
  id: string; // e.g. "local:f83a1b92c0"
  sourceId: string; // e.g. "f83a1b92c0"
  title: string;
  artist: string;
  album: string;
  duration: number;
  artwork: string;
  fileName: string;
  fileSize: number;
  fileFormat: string;
  mimeType: string;
  bitrate: number;
  addedAt: number;
  blob: Blob;
}

const AUDIO_EXT_RE = /\.(mp3|flac|wav|m4a|aac|ogg|opus|webm|wma|alac|aiff|aif|mp4|mpeg|mpga)$/i;
const LYRIC_EXT_RE = /\.(lrc|txt)$/i;

export function isSupportedAudioFile(file: File): boolean {
  if (file.type && file.type.startsWith('audio/')) return true;
  return AUDIO_EXT_RE.test(file.name);
}

export function isSidecarLyricsFile(file: File): boolean {
  return LYRIC_EXT_RE.test(file.name);
}

function openLocalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'sourceId' });
        store.createIndex('addedAt', 'addedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
  });
}

function hashFingerprint(str: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h1 ^= str.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0');
}

function decodeSmartBytes(bytes: Uint8Array, encodingByte: number): string {
  if (bytes.length === 0) return '';
  try {
    // 1 = UTF-16 with BOM, 2 = UTF-16BE without BOM, 3 = UTF-8, 0 = ISO-8859-1 / Windows-1251
    if (encodingByte === 1) {
      if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(bytes.subarray(2)).replace(/\0/g, '').trim();
      }
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(bytes.subarray(2)).replace(/\0/g, '').trim();
      }
      return new TextDecoder('utf-16le').decode(bytes).replace(/\0/g, '').trim();
    }
    if (encodingByte === 2) {
      return new TextDecoder('utf-16be').decode(bytes).replace(/\0/g, '').trim();
    }
    if (encodingByte === 3) {
      return new TextDecoder('utf-8').decode(bytes).replace(/\0/g, '').trim();
    }

    // encodingByte === 0: Try strict UTF-8 first; if invalid high bytes exist (very common in Russian MP3s!), decode as windows-1251
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\0/g, '').trim();
    } catch {
      try {
        return new TextDecoder('windows-1251').decode(bytes).replace(/\0/g, '').trim();
      } catch {
        return new TextDecoder('iso-8859-1').decode(bytes).replace(/\0/g, '').trim();
      }
    }
  } catch {
    return '';
  }
}

async function resizeCoverBlobToDataUrl(imgBytes: Uint8Array, mime: string): Promise<string> {
  return new Promise((resolve) => {
    try {
      const copy = new Uint8Array(imgBytes.byteLength);
      copy.set(imgBytes);
      const blob = new Blob([copy.buffer], { type: mime || 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      const cleanup = () => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      };
      const timer = window.setTimeout(() => {
        cleanup();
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
            cleanup();
            resolve('');
            return;
          }
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          cleanup();
          resolve(dataUrl);
        } catch {
          cleanup();
          resolve('');
        }
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        cleanup();
        resolve('');
      };
      img.src = url;
    } catch {
      resolve('');
    }
  });
}

function makeGenerativeCoverDataUrl(title: string, artist: string): string {
  const seed = hashFingerprint(`${artist}::${title}`);
  const palettes = [
    ['#0f2922', '#10b981', '#06b6d4'],
    ['#131c31', '#38bdf8', '#818cf8'],
    ['#231429', '#e879f9', '#2dd4bf'],
    ['#1f1c18', '#fb923c', '#34d399'],
    ['#112229', '#2dd4bf', '#3b82f6'],
  ];
  const pal = palettes[parseInt(seed.slice(0, 2), 16) % palettes.length];
  const letter = (title.trim()[0] || '♪').toUpperCase().replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${pal[0]}"/><stop offset="55%" stop-color="${pal[1]}" stop-opacity="0.55"/><stop offset="100%" stop-color="${pal[2]}" stop-opacity="0.75"/></linearGradient></defs><rect width="160" height="160" fill="#070b10"/><rect width="160" height="160" fill="url(#g)"/><circle cx="80" cy="80" r="46" fill="rgba(255,255,255,0.07)" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/><text x="80" y="94" text-anchor="middle" fill="rgba(255,255,255,0.9)" font-family="system-ui,-apple-system,sans-serif" font-size="40" font-weight="600">${letter}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

interface ParsedId3Meta {
  title?: string;
  artist?: string;
  album?: string;
  artwork?: string;
  lyrics?: string;
}

async function parseId3v2Metadata(file: File): Promise<ParsedId3Meta> {
  const result: ParsedId3Meta = {};
  try {
    const headSize = Math.min(file.size, 768 * 1024);
    const buf = await file.slice(0, headSize).arrayBuffer();
    const u8 = new Uint8Array(buf);
    if (u8.length < 10 || u8[0] !== 0x49 || u8[1] !== 0x44 || u8[2] !== 0x33) {
      return result;
    }

    const version = u8[3]; // 3 = ID3v2.3, 4 = ID3v2.4
    if (version < 3 || version > 4) return result;

    const flags = u8[5];
    const tagSize =
      ((u8[6] & 0x7f) << 21) |
      ((u8[7] & 0x7f) << 14) |
      ((u8[8] & 0x7f) << 7) |
      (u8[9] & 0x7f);

    let offset = 10;
    // Skip extended header if present
    if ((flags & 0x40) !== 0 && offset + 4 <= u8.length) {
      const extSize =
        version === 4
          ? ((u8[offset] & 0x7f) << 21) |
            ((u8[offset + 1] & 0x7f) << 14) |
            ((u8[offset + 2] & 0x7f) << 7) |
            (u8[offset + 3] & 0x7f)
          : (u8[offset] << 24) | (u8[offset + 1] << 16) | (u8[offset + 2] << 8) | u8[offset + 3];
      offset += extSize;
    }

    const limit = Math.min(u8.length, 10 + tagSize);
    while (offset + 10 <= limit) {
      if (u8[offset] === 0) break;
      const frameId = String.fromCharCode(
        u8[offset],
        u8[offset + 1],
        u8[offset + 2],
        u8[offset + 3]
      );
      const frameSize =
        version === 4
          ? ((u8[offset + 4] & 0x7f) << 21) |
            ((u8[offset + 5] & 0x7f) << 14) |
            ((u8[offset + 6] & 0x7f) << 7) |
            (u8[offset + 7] & 0x7f)
          : ((u8[offset + 4] << 24) >>> 0) +
            (u8[offset + 5] << 16) +
            (u8[offset + 6] << 8) +
            u8[offset + 7];

      if (frameSize <= 0 || offset + 10 + frameSize > u8.length) {
        break;
      }

      const body = u8.subarray(offset + 10, offset + 10 + frameSize);
      if (frameId === 'TIT2' && body.length > 1) {
        result.title = decodeSmartBytes(body.subarray(1), body[0]) || result.title;
      } else if (frameId === 'TPE1' && body.length > 1) {
        result.artist = decodeSmartBytes(body.subarray(1), body[0]) || result.artist;
      } else if (frameId === 'TALB' && body.length > 1) {
        result.album = decodeSmartBytes(body.subarray(1), body[0]) || result.album;
      } else if (frameId === 'USLT' && body.length > 5 && !result.lyrics) {
        const enc = body[0];
        // Skip 1 byte enc + 3 bytes language + null-terminated content descriptor
        let p = 4;
        if (enc === 1 || enc === 2) {
          while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
          p += 2;
        } else {
          while (p < body.length && body[p] !== 0) p++;
          p += 1;
        }
        if (p < body.length) {
          result.lyrics = decodeSmartBytes(body.subarray(p), enc);
        }
      } else if (frameId === 'APIC' && body.length > 16 && !result.artwork) {
        const enc = body[0];
        let p = 1;
        while (p < body.length && body[p] !== 0) p++;
        const mime = new TextDecoder('iso-8859-1').decode(body.subarray(1, p)) || 'image/jpeg';
        p += 1; // skip null after mime
        p += 1; // skip picture type byte
        if (enc === 1 || enc === 2) {
          while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
          p += 2;
        } else {
          while (p < body.length && body[p] !== 0) p++;
          p += 1;
        }
        if (p < body.length) {
          const thumb = await resizeCoverBlobToDataUrl(body.subarray(p), mime);
          if (thumb) result.artwork = thumb;
        }
      }

      offset += 10 + frameSize;
    }
  } catch {
    // ignore malformed tags
  }
  return result;
}

function parseArtistTitleFromFilename(fileName: string): { artist: string; title: string } {
  const base = fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/^[\d]{1,3}[\s._-]+/, '')
    .replace(/_/g, ' ')
    .trim();

  const sepMatch = base.match(/^(.+?)\s+(?:—|–|-)\s+(.+)$/);
  if (sepMatch) {
    const artist = sepMatch[1].trim();
    const title = sepMatch[2].trim();
    if (artist && title) {
      return { artist, title };
    }
  }
  return { artist: 'На устройстве', title: base || 'Локальный трек' };
}

function probeAudioDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(file);
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const cleanup = () => {
        try {
          audio.removeAttribute('src');
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      };
      const timer = window.setTimeout(() => {
        cleanup();
        resolve(0);
      }, 2800);

      audio.onloadedmetadata = () => {
        window.clearTimeout(timer);
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration) : 0;
        cleanup();
        resolve(dur);
      };
      audio.onerror = () => {
        window.clearTimeout(timer);
        cleanup();
        resolve(0);
      };
      audio.src = url;
    } catch {
      resolve(0);
    }
  });
}

export function recordToTrack(rec: Omit<StoredLocalTrackRecord, 'blob'>): Track {
  return {
    id: rec.id,
    source: 'local',
    sourceId: rec.sourceId,
    title: rec.title,
    artist: rec.artist,
    album: rec.album,
    duration: rec.duration,
    artwork: rec.artwork,
    fileSize: rec.fileSize,
    fileFormat: rec.fileFormat,
    addedAt: rec.addedAt,
  };
}

export async function listLocalTracks(): Promise<Track[]> {
  try {
    const db = await openLocalDb();
    return await new Promise<Track[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result || []) as StoredLocalTrackRecord[];
        rows.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
        resolve(rows.map((r) => recordToTrack(r)));
        db.close();
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return [];
  }
}

export async function getLocalTrackRecord(sourceIdOrId: string): Promise<StoredLocalTrackRecord | null> {
  const cleanKey = sourceIdOrId.startsWith('local:') ? sourceIdOrId.slice(6) : sourceIdOrId;
  try {
    const db = await openLocalDb();
    return await new Promise<StoredLocalTrackRecord | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(cleanKey);
      req.onsuccess = () => {
        resolve((req.result as StoredLocalTrackRecord) || null);
        db.close();
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

export async function importAudioFiles(
  fileList: File[] | FileList,
  onProgress?: (done: number, total: number) => void
): Promise<{ added: Track[]; lyricsPaired: number }> {
  const allFiles = Array.from(fileList);
  const audioFiles = allFiles.filter(isSupportedAudioFile);
  const lyricFiles = allFiles.filter(isSidecarLyricsFile);

  // Map sidecar .lrc / .txt by base filename (lowercased)
  const sidecarMap = new Map<string, string>();
  for (const lf of lyricFiles) {
    try {
      const rawTxt = await lf.text();
      if (rawTxt.trim()) {
        const stem = lf.name.replace(/\.[^/.]+$/, '').trim().toLowerCase();
        sidecarMap.set(stem, rawTxt.trim());
      }
    } catch {
      // ignore
    }
  }

  const added: Track[] = [];
  let lyricsPaired = 0;
  if (audioFiles.length === 0) {
    return { added, lyricsPaired };
  }

  const db = await openLocalDb();
  const baseTs = Date.now();

  for (let i = 0; i < audioFiles.length; i++) {
    const f = audioFiles[i];
    if (onProgress) onProgress(i + 1, audioFiles.length);

    const sourceId = hashFingerprint(`${f.name}::${f.size}::${f.lastModified}`);
    const id = `local:${sourceId}`;

    const [id3, duration] = await Promise.all([parseId3v2Metadata(f), probeAudioDuration(f)]);
    const fallbackNames = parseArtistTitleFromFilename(f.name);

    const title = (id3.title || fallbackNames.title).trim();
    const artist = (id3.artist || fallbackNames.artist).trim();
    const album = (id3.album || '').trim();
    const artwork = id3.artwork || makeGenerativeCoverDataUrl(title, artist);

    const extMatch = f.name.match(/\.([a-z0-9]+)$/i);
    const fileFormat = (extMatch ? extMatch[1] : 'AUDIO').toUpperCase();
    const mimeType = f.type || (fileFormat === 'FLAC' ? 'audio/flac' : fileFormat === 'WAV' ? 'audio/wav' : 'audio/mpeg');
    const bitrate =
      duration > 0 ? Math.max(64, Math.min(4608, Math.round((f.size * 8) / (duration * 1000)))) : 320;

    // Pair sidecar .lrc or embedded ID3 USLT lyrics into IZNOFY's custom lyrics store
    const stem = f.name.replace(/\.[^/.]+$/, '').trim().toLowerCase();
    const sidecarText = sidecarMap.get(stem) || id3.lyrics;
    if (sidecarText) {
      try {
        const lyrKey = `iznofy_custom_lyrics::${artist.toLowerCase()}::${title.toLowerCase()}`;
        if (!localStorage.getItem(lyrKey)) {
          localStorage.setItem(lyrKey, sidecarText);
          lyricsPaired++;
        }
      } catch {
        // ignore
      }
    }

    const record: StoredLocalTrackRecord = {
      id,
      sourceId,
      title,
      artist,
      album,
      duration,
      artwork,
      fileName: f.name,
      fileSize: f.size,
      fileFormat,
      mimeType,
      bitrate,
      addedAt: baseTs + (audioFiles.length - i),
      blob: f,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });

    added.push(recordToTrack(record));
  }

  db.close();
  return { added, lyricsPaired };
}

export async function updateLocalTrackMeta(
  sourceIdOrId: string,
  patch: { title: string; artist: string; album?: string }
): Promise<Track | null> {
  const cleanKey = sourceIdOrId.startsWith('local:') ? sourceIdOrId.slice(6) : sourceIdOrId;
  try {
    const db = await openLocalDb();
    return await new Promise<Track | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(cleanKey);
      getReq.onsuccess = () => {
        const rec = getReq.result as StoredLocalTrackRecord | undefined;
        if (!rec) {
          db.close();
          resolve(null);
          return;
        }
        rec.title = patch.title.trim() || rec.title;
        rec.artist = patch.artist.trim() || rec.artist;
        if (patch.album !== undefined) rec.album = patch.album.trim();
        if (rec.artwork.startsWith('data:image/svg+xml')) {
          rec.artwork = makeGenerativeCoverDataUrl(rec.title, rec.artist);
        }
        const putReq = store.put(rec);
        putReq.onsuccess = () => {
          db.close();
          resolve(recordToTrack(rec));
        };
        putReq.onerror = () => {
          db.close();
          resolve(null);
        };
      };
      getReq.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

export async function deleteLocalTrack(sourceIdOrId: string): Promise<void> {
  const cleanKey = sourceIdOrId.startsWith('local:') ? sourceIdOrId.slice(6) : sourceIdOrId;
  try {
    const db = await openLocalDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(cleanKey);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // ignore
  }
}

export async function clearAllLocalTracks(): Promise<void> {
  try {
    const db = await openLocalDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // ignore
  }
}
