import { AudioSource, ResolvedStreamInfo, Track } from '../types';

const CACHE_TTL_MS = 10 * 60 * 1000;

export const sharedResolveCache = new Map<string, { info: ResolvedStreamInfo; ts: number }>();
const inFlightPrewarm = new Set<string>();
let hoverTimer: number | null = null;

export function makeResolveCacheKey(track: Pick<Track, 'source' | 'sourceId' | 'id'>): string {
  return `${track.source}:${track.sourceId || track.id}`;
}

/**
 * Rewrites legacy OVH/throttled thumbnail URLs (e.g. piped-proxy.ducks.party or /api/img?url=...ducks.party)
 * directly to fast RU-reachable CDNs (proxy.piped.private.coffee / inv.nadeko.net) so <img> never stalls
 * or consumes the browser's 6-connection-per-origin HTTP/1.1 budget on 127.0.0.1!
 */
export function normalizeArtworkUrl(raw?: string, fallbackVideoId?: string): string {
  if (!raw) {
    if (fallbackVideoId && /^[a-zA-Z0-9_-]{11}$/.test(fallbackVideoId)) {
      return `https://inv.nadeko.net/vi/${fallbackVideoId}/hqdefault.jpg`;
    }
    return '';
  }
  let u = raw;
  if (u.startsWith('/api/img?url=')) {
    try {
      const inner = decodeURIComponent(u.slice('/api/img?url='.length));
      if (
        inner.includes('piped-proxy.ducks.party') ||
        inner.includes('proxy.piped.private.coffee') ||
        inner.includes('mzstatic.com') ||
        inner.includes('rs-cont.ru') ||
        inner.includes('hitplayer.ru') ||
        inner.includes('inv.nadeko.net')
      ) {
        u = inner;
      } else if (inner.includes('ytimg.com/vi/')) {
        const m = inner.match(/\/vi\/([a-zA-Z0-9_-]{11})\//);
        if (m) return `https://inv.nadeko.net/vi/${m[1]}/hqdefault.jpg`;
      }
    } catch {
      // keep raw
    }
  }
  if (u.includes('piped-proxy.ducks.party')) {
    u = u.replace('piped-proxy.ducks.party', 'proxy.piped.private.coffee');
  }
  if (u.includes('i.ytimg.com/vi/') || u.includes('img.youtube.com/vi/')) {
    const m = u.match(/\/vi\/([a-zA-Z0-9_-]{11})\//);
    if (m) return `https://inv.nadeko.net/vi/${m[1]}/hqdefault.jpg`;
  }
  return u;
}

export async function prewarmTrackResolve(
  track?: Track | null,
  fallbackOrder: AudioSource[] = ['ytmusic', 'soundcloud', 'audius']
): Promise<void> {
  if (!track || !track.title || track.source === 'local') return;
  const key = makeResolveCacheKey(track);
  const existing = sharedResolveCache.get(key);
  if (existing && Date.now() - existing.ts < CACHE_TTL_MS) return;
  if (inFlightPrewarm.has(key) || inFlightPrewarm.size >= 2) return;

  inFlightPrewarm.add(key);
  try {
    const res = await fetch('/api/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: track.title,
        artist: track.artist,
        duration: Math.round(track.duration || 0),
        source: track.source,
        sourceId: track.sourceId,
        fallbackOrder,
      }),
    });
    if (res.ok) {
      const info: ResolvedStreamInfo = await res.json();
      sharedResolveCache.set(key, { info, ts: Date.now() });
    }
  } catch {
    // ignore background prewarm failure
  } finally {
    inFlightPrewarm.delete(key);
  }
}

export function scheduleHoverPrewarm(track: Track): void {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer);
  }
  hoverTimer = window.setTimeout(() => {
    hoverTimer = null;
    void prewarmTrackResolve(track);
  }, 140);
}

export function cancelHoverPrewarm(): void {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer);
    hoverTimer = null;
  }
}
