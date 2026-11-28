import { Track } from '../types';

const PROGRESS_KEY = 'iznofy_book_progress_v1';

export interface BookProgressEntry {
  track: Track;
  positionSec: number;
  durationSec: number;
  updatedAt: number;
}

function readAllMap(): Record<string, BookProgressEntry> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllMap(map: Record<string, BookProgressEntry>): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent('iznofy-book-progress-changed'));
  } catch {
    // ignore quota
  }
}

export function getBookProgress(trackId: string): BookProgressEntry | null {
  if (!trackId) return null;
  const map = readAllMap();
  return map[trackId] || null;
}

export function saveBookProgress(
  track: Track,
  positionSec: number,
  durationSec: number
): void {
  if (!track?.id || !Number.isFinite(positionSec) || positionSec < 8) return;
  const map = readAllMap();
  const effDur = durationSec > 0 ? durationSec : track.duration || 0;
  // Keep clean entry with lightweight artwork
  const cleanTrack: Track = {
    ...track,
    kind: track.kind || 'audiobook',
    duration: effDur,
  };
  map[track.id] = {
    track: cleanTrack,
    positionSec: Math.floor(positionSec),
    durationSec: Math.floor(effDur),
    updatedAt: Date.now(),
  };

  // Cap stored entries at 40 most recent books
  const entries = Object.entries(map).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const trimmed: Record<string, BookProgressEntry> = {};
  for (const [k, v] of entries.slice(0, 40)) {
    trimmed[k] = v;
  }
  writeAllMap(trimmed);
}

export function removeBookProgress(trackId: string): void {
  const map = readAllMap();
  if (map[trackId]) {
    delete map[trackId];
    writeAllMap(map);
  }
}

export function listRecentAudiobooks(): BookProgressEntry[] {
  const map = readAllMap();
  return Object.values(map).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function formatBookDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}
