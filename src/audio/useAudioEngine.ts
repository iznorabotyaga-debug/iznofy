import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioSource, EQ_PRESETS, ResolvedStreamInfo, SOURCE_META, Track } from '../types';
import { getLocalTrackRecord } from './localTracksDb';
import { getBookProgress, saveBookProgress } from './audiobooksDb';
import {
  getOfflineSettings,
  getOfflineSong,
  saveOfflineSong,
  touchOfflineSongPlayed,
} from './offlineCacheDb';
import { makeResolveCacheKey, normalizeArtworkUrl, prewarmTrackResolve, sharedResolveCache } from './turboPrewarm';

const EQ_FREQS = [60, 230, 910, 3600, 14000];

// Tiny 46-byte valid PCM WAV (1 sample silence) used synchronously on first user click to permanently unlock <audio>
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRi4AAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQoAAAAAAA==';

function isFragmentedMp4(chunk: Uint8Array): boolean {
  if (chunk.length < 12) return false;
  const box = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
  if (box !== 'ftyp' && box !== 'styp') return false;
  const brand = String.fromCharCode(chunk[8], chunk[9], chunk[10], chunk[11]);
  return brand === 'dash' || brand === 'iso5' || brand === 'iso6' || brand === 'cmfc';
}

export function useAudioEngine(onToast?: (msg: string, type?: 'info' | 'success' | 'warn') => void) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unlockedRef = useRef(false);
  const objectUrlRef = useRef<string | null>(null);
  const playSessionRef = useRef<number>(0);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const graphConnectedRef = useRef(false);

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [streamInfo, setStreamInfo] = useState<ResolvedStreamInfo | null>(null);
  const [alternatives, setAlternatives] = useState<Record<AudioSource, Track | null>>({
    ytmusic: null,
    soundcloud: null,
    audius: null,
    local: null,
  });

  const [queue, setQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.9);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');

  const [fallbackOrder, setFallbackOrder] = useState<AudioSource[]>(['ytmusic', 'soundcloud', 'audius']);
  const [eqPresetId, setEqPresetId] = useState<string>('flat');
  const [eqGains, setEqGains] = useState<[number, number, number, number, number]>([0, 0, 0, 0, 0]);
  const [playbackRate, setPlaybackRateState] = useState<number>(1);
  const playbackRateRef = useRef<number>(1);
  const [sleepRemainingSec, setSleepRemainingSec] = useState<number>(0);

  const resolveAbortRef = useRef<AbortController | null>(null);
  const failedSourcesRef = useRef<Set<AudioSource>>(new Set());
  const pendingSeekRef = useRef<number | null>(null);
  const seekingLockUntilRef = useRef<number>(0);
  const onQueueEndRequestRef = useRef<(() => Promise<Track[] | null>) | null>(null);
  const refillingAtEndRef = useRef(false);

  const setOnQueueEndRequest = useCallback((fn: (() => Promise<Track[] | null>) | null) => {
    onQueueEndRequestRef.current = fn;
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    const clamped = Math.max(0.5, Math.min(2.5, rate));
    playbackRateRef.current = clamped;
    setPlaybackRateState(clamped);
    if (audioRef.current) {
      try {
        audioRef.current.playbackRate = clamped;
      } catch {
        // ignore
      }
    }
  }, []);

  const setSleepTimerMinutes = useCallback(
    (minutes: number) => {
      if (!minutes || minutes <= 0) {
        setSleepRemainingSec(0);
        if (onToast) onToast('Таймер сна отключён', 'info');
        return;
      }
      setSleepRemainingSec(Math.round(minutes * 60));
      if (onToast) onToast(`Таймер сна: пауза через ${minutes} мин`, 'success');
    },
    [onToast]
  );

  // Sleep Timer countdown
  useEffect(() => {
    if (sleepRemainingSec <= 0) return;
    const t = window.setInterval(() => {
      setSleepRemainingSec((prev) => {
        if (prev <= 1) {
          if (audioRef.current && !audioRef.current.paused) {
            audioRef.current.pause();
          }
          if (onToast) onToast('Таймер сна сработал — воспроизведение на паузе', 'info');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [onToast, sleepRemainingSec > 0]);

  // Save audiobook / long-track progress every 5s while playing
  useEffect(() => {
    if (!currentTrack || !isPlaying) return;
    const isBook = currentTrack.kind === 'audiobook' || (duration || currentTrack.duration || 0) >= 900;
    if (!isBook) return;
    const saveNow = () => {
      const audio = audioRef.current;
      if (audio && audio.currentTime >= 8) {
        saveBookProgress(
          currentTrack,
          audio.currentTime,
          duration || audio.duration || currentTrack.duration || 0
        );
      }
    };
    const t = window.setInterval(saveNow, 5000);
    return () => {
      saveNow();
      window.clearInterval(t);
    };
  }, [currentTrack, duration, isPlaying]);

  const cleanupObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      try {
        URL.revokeObjectURL(objectUrlRef.current);
      } catch {
        // ignore
      }
      objectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = 0.9;
    audioRef.current = audio;

    const applyPendingSeek = () => {
      const pending = pendingSeekRef.current;
      if (pending === null || audio.src === SILENT_WAV_DATA_URI) return;
      if (audio.readyState >= 1) {
        const maxDur =
          audio.duration && Number.isFinite(audio.duration) && audio.duration > 0.5
            ? audio.duration
            : pending + 1;
        const target = Math.max(0, Math.min(pending, Math.max(0, maxDur - 0.15)));
        let canSeekNow = true;
        try {
          if (audio.seekable && audio.seekable.length > 0) {
            const sEnd = audio.seekable.end(audio.seekable.length - 1);
            if (sEnd > 0.5 && target > sEnd + 1.0 && audio.readyState < 3) {
              canSeekNow = false;
            }
          } else if (audio.readyState < 2) {
            canSeekNow = false;
          }
        } catch {
          // ignore
        }
        if (canSeekNow) {
          try {
            seekingLockUntilRef.current = Date.now() + 900;
            audio.currentTime = target;
            pendingSeekRef.current = null;
          } catch {
            // retry on canplay
          }
        }
      }
    };

    let rafId = 0;
    const stopRaf = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
    const tickRaf = () => {
      if (
        audio.paused ||
        audio.ended ||
        audio.src === SILENT_WAV_DATA_URI
      ) {
        rafId = 0;
        return;
      }
      if (!(Date.now() < seekingLockUntilRef.current && pendingSeekRef.current !== null)) {
        setCurrentTime(audio.currentTime || 0);
      }
      rafId = requestAnimationFrame(tickRaf);
    };
    const startRaf = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(tickRaf);
      }
    };

    const onTimeUpdate = () => {
      if (Date.now() < seekingLockUntilRef.current && pendingSeekRef.current !== null) return;
      setCurrentTime(audio.currentTime || 0);
    };
    const onLoadedMeta = () => {
      if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0.5) {
        setDuration(audio.duration);
      }
      try {
        audio.playbackRate = playbackRateRef.current;
      } catch {
        // ignore
      }
      applyPendingSeek();
    };
    const onCanPlay = () => {
      applyPendingSeek();
      if (audio.src !== SILENT_WAV_DATA_URI && !audio.seeking) {
        setIsLoading(false);
      }
    };
    const onSeeked = () => {
      seekingLockUntilRef.current = 0;
      setCurrentTime(audio.currentTime || 0);
      setIsLoading(false);
    };
    const onPlaying = () => {
      if (audio.src !== SILENT_WAV_DATA_URI) {
        setIsPlaying(true);
        setIsLoading(false);
        startRaf();
      }
    };
    const onPause = () => {
      stopRaf();
      if (audio.src !== SILENT_WAV_DATA_URI) {
        setIsPlaying(false);
      }
    };
    const onWaiting = () => {
      if (!audio.paused && audio.src !== SILENT_WAV_DATA_URI) {
        setIsLoading(true);
      }
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMeta);
    audio.addEventListener('durationchange', onLoadedMeta);
    audio.addEventListener('loadeddata', onCanPlay);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);

    return () => {
      stopRaf();
      audio.pause();
      cleanupObjectUrl();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMeta);
      audio.removeEventListener('durationchange', onLoadedMeta);
      audio.removeEventListener('loadeddata', onCanPlay);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
    };
  }, [cleanupObjectUrl]);

  // Connect WebAudio 5-Band EQ on demand when user changes EQ from flat
  const connectEqGraph = useCallback((initialGains: [number, number, number, number, number]) => {
    const audio = audioRef.current;
    if (!audio || /Android/i.test(navigator.userAgent)) return;
    if (!graphConnectedRef.current) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const sourceNode = ctx.createMediaElementSource(audio);
        const filters = EQ_FREQS.map((freq, idx) => {
          const f = ctx.createBiquadFilter();
          f.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
          f.frequency.value = freq;
          f.gain.value = initialGains[idx];
          return f;
        });
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.8;

        let prev: AudioNode = sourceNode;
        for (const f of filters) {
          prev.connect(f);
          prev = f;
        }
        prev.connect(analyser);
        analyser.connect(ctx.destination);

        audioCtxRef.current = ctx;
        filtersRef.current = filters;
        analyserRef.current = analyser;
        graphConnectedRef.current = true;
      } catch {
        // Native audio continues unaffected
      }
    }
    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
  }, []);

  useEffect(() => {
    filtersRef.current.forEach((f, idx) => {
      f.gain.value = eqGains[idx] ?? 0;
    });
  }, [eqGains]);

  const applyEqPreset = useCallback(
    (presetId: string) => {
      const found = EQ_PRESETS.find((p) => p.id === presetId);
      if (found) {
        const nextGains = [...found.gains] as [number, number, number, number, number];
        setEqPresetId(found.id);
        setEqGains(nextGains);
        if (presetId !== 'flat') {
          connectEqGraph(nextGains);
        }
      }
    },
    [connectEqGraph]
  );

  const setBandGain = useCallback(
    (bandIdx: number, val: number) => {
      setEqPresetId('custom');
      setEqGains((prev) => {
        const next = [...prev] as [number, number, number, number, number];
        next[bandIdx] = val;
        connectEqGraph(next);
        return next;
      });
    },
    [connectEqGraph]
  );

  const fetchAlternatives = useCallback(async (track: Track) => {
    try {
      const r = await fetch(
        `/api/alternatives?title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist)}`
      );
      if (r.ok) {
        const data = await r.json();
        setAlternatives({
          ytmusic: data.ytmusic || (track.source === 'ytmusic' ? track : null),
          soundcloud: data.soundcloud || (track.source === 'soundcloud' ? track : null),
          audius: data.audius || (track.source === 'audius' ? track : null),
          local: track.source === 'local' ? track : null,
        });
      }
    } catch {
      // ignore
    }
  }, []);

  // Synchronously unlock <audio> inside the user click gesture before any async fetch
  const unlockGestureSync = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    if (!unlockedRef.current) {
      unlockedRef.current = true;
      try {
        audio.src = SILENT_WAV_DATA_URI;
        const p = audio.play();
        if (p) p.catch(() => {});
      } catch {
        // ignore
      }
    }
  }, []);

  const prewarmTrack = useCallback(
    async (track?: Track | null) => {
      await prewarmTrackResolve(track, fallbackOrder);
    },
    [fallbackOrder]
  );

  // Stream via MSE ChunkDemuxer for DASH/HLS fMP4 (bypasses Windows Media Foundation ftyp-dash rejection)
  // or via direct native <audio src> fast-path for progressive MP3 / M4A (zero double-fetch!)
  const attachAndPlayStream = useCallback(
    async (
      streamUrl: string,
      expectedDuration: number,
      container: 'fmp4' | 'mp3' | undefined,
      signal: AbortSignal,
      sessionId: number,
      trackToCache?: Track,
      cacheMeta?: { mime?: string; bitrate?: number; artwork?: string }
    ) => {
      const audio = audioRef.current;
      if (!audio) return;

      // Fast-path for progressive MP3 / standard M4A: single HTTP stream straight into <audio>!
      if (container === 'mp3') {
        cleanupObjectUrl();
        audio.pause();
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            audio.removeEventListener('error', onMediaErr);
            audio.removeEventListener('playing', onOk);
            audio.removeEventListener('canplay', onOk);
            signal.removeEventListener('abort', onAbort);
            if (err) reject(err);
            else resolve();
          };
          const onAbort = () => finish(new DOMException('Aborted', 'AbortError'));
          const onOk = () => finish();
          const onMediaErr = () => {
            const code = audio.error?.code;
            finish(new Error(`Audio stream error${code ? ` (${code})` : ''}`));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          audio.addEventListener('error', onMediaErr, { once: true });
          audio.addEventListener('playing', onOk, { once: true });
          audio.addEventListener('canplay', onOk, { once: true });
          audio.src = streamUrl;
          audio.load();
          audio.play().catch((playErr: Error) => {
            if (playErr?.name === 'NotAllowedError') {
              // Autoplay blocked until user taps play — do not treat stream as broken
              finish();
            } else {
              finish(playErr);
            }
          });
        });
        if (!signal.aborted && playSessionRef.current === sessionId) {
          setIsPlaying(!audio.paused);
          setIsLoading(false);
          if (trackToCache && !streamUrl.startsWith('blob:') && getOfflineSettings().autoCache) {
            window.setTimeout(() => {
              if (signal.aborted || playSessionRef.current !== sessionId) return;
              fetch(streamUrl, { signal })
                .then((r) => (r.ok ? r.blob() : null))
                .then((blob) => {
                  if (!blob || blob.size < 4096 || signal.aborted) return;
                  saveOfflineSong(trackToCache, blob, {
                    mime: cacheMeta?.mime || blob.type || 'audio/mpeg',
                    container: 'mp3',
                    bitrate: cacheMeta?.bitrate || 320,
                    duration: expectedDuration,
                    artworkUrl: cacheMeta?.artwork || trackToCache.artwork,
                  });
                })
                .catch(() => {});
            }, 1400);
          }
        }
        return;
      }

      const mseCodec = 'audio/mp4; codecs="mp4a.40.2"';
      const canUseMse =
        typeof window.MediaSource !== 'undefined' && window.MediaSource.isTypeSupported(mseCodec);

      const resp = await fetch(streamUrl, { signal });
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const first = await reader.read();
      if (signal.aborted || playSessionRef.current !== sessionId) {
        reader.cancel().catch(() => {});
        return;
      }
      if (first.done || !first.value || first.value.length === 0) {
        reader.cancel().catch(() => {});
        throw new Error('Empty audio stream');
      }

      const firstChunk = first.value;

      // Case 1: Fragmented MP4 (YouTube itag=140 ftypdash or SoundCloud ftypiso5) -> MSE SourceBuffer!
      if (canUseMse && isFragmentedMp4(firstChunk)) {
        cleanupObjectUrl();
        const ms = new MediaSource();
        const objUrl = URL.createObjectURL(ms);
        objectUrlRef.current = objUrl;

        audio.pause();
        audio.src = objUrl;

        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
          ms.addEventListener(
            'sourceopen',
            () => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            },
            { once: true }
          );
        });

        if (signal.aborted || playSessionRef.current !== sessionId) {
          reader.cancel().catch(() => {});
          return;
        }

        if (expectedDuration > 0 && Number.isFinite(expectedDuration)) {
          try {
            ms.duration = expectedDuration;
          } catch {
            // ignore
          }
        }

        const sb = ms.addSourceBuffer(mseCodec);
        const appendChunk = (chunk: Uint8Array) =>
          new Promise<void>((resolve, reject) => {
            const onEnd = () => {
              sb.removeEventListener('updateend', onEnd);
              sb.removeEventListener('error', onErr);
              resolve();
            };
            const onErr = () => {
              sb.removeEventListener('updateend', onEnd);
              sb.removeEventListener('error', onErr);
              reject(new Error('MSE SourceBuffer error'));
            };
            sb.addEventListener('updateend', onEnd);
            sb.addEventListener('error', onErr);
            const copy = new Uint8Array(chunk.byteLength);
            copy.set(chunk);
            sb.appendBuffer(copy.buffer);
          });

        const shouldAutoCache =
          Boolean(trackToCache) && !streamUrl.startsWith('blob:') && getOfflineSettings().autoCache;
        const collectedChunks: Uint8Array[] = shouldAutoCache ? [firstChunk] : [];

        await appendChunk(firstChunk);

        // Read one more chunk if firstChunk was tiny (<16 KB init-only segment) so audio starts smoothly
        let startedPlay = false;
        const startAudioNow = () => {
          if (startedPlay || signal.aborted || playSessionRef.current !== sessionId) return;
          startedPlay = true;
          audio
            .play()
            .then(() => {
              setIsPlaying(true);
              setIsLoading(false);
            })
            .catch(() => {
              setIsLoading(false);
            });
        };

        if (firstChunk.byteLength >= 4096) {
          startAudioNow();
        }

        // Pump remaining chunks in background
        (async () => {
          let completedAll = false;
          try {
            while (!signal.aborted && playSessionRef.current === sessionId) {
              // Backpressure: pause reading if >60s ahead of playhead
              if (sb.buffered.length > 0) {
                const bufferedEnd = sb.buffered.end(sb.buffered.length - 1);
                if (bufferedEnd - audio.currentTime > 60) {
                  await new Promise((r) => setTimeout(r, 120));
                  continue;
                }
              }
              const next = await reader.read();
              if (next.done || !next.value) {
                completedAll = true;
                if (ms.readyState === 'open' && !sb.updating) {
                  try {
                    ms.endOfStream();
                  } catch {
                    // ignore
                  }
                }
                startAudioNow();
                break;
              }
              if (shouldAutoCache) {
                collectedChunks.push(next.value);
              }
              if (ms.readyState !== 'open') break;
              await appendChunk(next.value);
              startAudioNow();
            }
            if (completedAll && shouldAutoCache && trackToCache && collectedChunks.length > 0) {
              const parts = collectedChunks.map((c) => {
                const copy = new Uint8Array(c.byteLength);
                copy.set(c);
                return copy.buffer;
              });
              const fullBlob = new Blob(parts, { type: cacheMeta?.mime || 'audio/mp4' });
              saveOfflineSong(trackToCache, fullBlob, {
                mime: cacheMeta?.mime || 'audio/mp4',
                container: 'fmp4',
                bitrate: cacheMeta?.bitrate || 128,
                duration: expectedDuration,
                artworkUrl: cacheMeta?.artwork || trackToCache.artwork,
              });
            }
          } catch {
            // Stream closed or switched track
          } finally {
            reader.cancel().catch(() => {});
          }
        })();
        return;
      }

      // Case 2: Progressive MP3 (Audius / Deezer RU) or standard progressive M4A (Apple/iTunes RU)
      reader.cancel().catch(() => {});
      cleanupObjectUrl();
      audio.pause();
      audio.src = streamUrl;
      audio.load();
      await audio.play();
      setIsPlaying(true);
      setIsLoading(false);
      if (trackToCache && !streamUrl.startsWith('blob:') && getOfflineSettings().autoCache) {
        window.setTimeout(() => {
          if (signal.aborted || playSessionRef.current !== sessionId) return;
          fetch(streamUrl, { signal })
            .then((r) => (r.ok ? r.blob() : null))
            .then((blob) => {
              if (!blob || blob.size < 4096 || signal.aborted) return;
              saveOfflineSong(trackToCache, blob, {
                mime: cacheMeta?.mime || blob.type || 'audio/mpeg',
                container: 'mp3',
                bitrate: cacheMeta?.bitrate || 320,
                duration: expectedDuration,
                artworkUrl: cacheMeta?.artwork || trackToCache.artwork,
              });
            })
            .catch(() => {});
        }, 1400);
      }
    },
    [cleanupObjectUrl]
  );

  const loadAndPlay = useCallback(
    async (track: Track, preferredSource?: AudioSource, startAtSec?: number, skipTurbo?: boolean) => {
      if (resolveAbortRef.current) {
        resolveAbortRef.current.abort();
      }
      const ctrl = new AbortController();
      resolveAbortRef.current = ctrl;
      const sessionId = ++playSessionRef.current;

      const normalizedTrack: Track = {
        ...track,
        artwork: normalizeArtworkUrl(track.artwork, track.source === 'ytmusic' ? track.sourceId : undefined),
      };
      setCurrentTrack(normalizedTrack);
      setIsLoading(true);

      let resumePos: number | null = typeof startAtSec === 'number' && startAtSec > 2 ? startAtSec : null;
      if (resumePos === null && (track.kind === 'audiobook' || (track.duration || 0) >= 1200)) {
        const saved = getBookProgress(track.id);
        if (saved && saved.positionSec > 10 && (!track.duration || saved.positionSec < track.duration - 20)) {
          resumePos = saved.positionSec;
        }
      }
      setCurrentTime(resumePos || 0);
      pendingSeekRef.current = resumePos;
      seekingLockUntilRef.current = resumePos ? Date.now() + 1800 : 0;
      setDuration(track.duration || 0);

      // Fast-path for tracks stored directly on the user's device ("Треки на устройстве")
      if (track.source === 'local' && (!preferredSource || preferredSource === 'local')) {
        try {
          const rec = await getLocalTrackRecord(track.sourceId || track.id);
          if (ctrl.signal.aborted || playSessionRef.current !== sessionId) return;
          if (!rec || !rec.blob) {
            throw new Error('Файл трека не найден в памяти устройства');
          }

          cleanupObjectUrl();
          const blobUrl = URL.createObjectURL(rec.blob);
          objectUrlRef.current = blobUrl;

          const effDur = rec.duration || track.duration || 0;
          const localInfo: ResolvedStreamInfo = {
            activeSource: 'local',
            sourceId: rec.sourceId,
            streamUrl: blobUrl,
            bitrate: rec.bitrate || 320,
            mime: rec.mimeType || 'audio/mpeg',
            container: 'mp3',
            duration: effDur,
            artwork: rec.artwork || track.artwork,
            matchedTitle: rec.title || track.title,
            matchedArtist: rec.artist || track.artist,
            wasFallback: false,
            requestedSource: 'local',
          };
          setStreamInfo(localInfo);
          if (effDur > 0) setDuration(effDur);

          const audio = audioRef.current;
          if (audio) {
            audio.pause();
            audio.src = blobUrl;
            audio.load();
            await audio.play();
          }
          if (!ctrl.signal.aborted && playSessionRef.current === sessionId) {
            setIsPlaying(true);
            setIsLoading(false);
          }

          fetch('/api/history', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ track }),
          }).catch(() => {});

          fetchAlternatives(track);

          if ('mediaSession' in navigator) {
            try {
              navigator.mediaSession.metadata = new MediaMetadata({
                title: track.title,
                artist: track.artist,
                album: track.album || 'На устройстве · IZNOFY',
                artwork: track.artwork ? [{ src: track.artwork, sizes: '512x512', type: 'image/jpeg' }] : [],
              });
            } catch {
              // ignore
            }
          }
          return;
        } catch (localErr: unknown) {
          if ((localErr as Error)?.name === 'AbortError' || playSessionRef.current !== sessionId) return;
          setIsLoading(false);
          setIsPlaying(false);
          if (onToast) {
            onToast((localErr as Error)?.message || 'Не удалось воспроизвести локальный файл', 'warn');
          }
          return;
        }
      }

      // Check Offline Cache first so cached songs work 100% WITHOUT internet (with full seeking!)
      if (track.source !== 'local' && !preferredSource) {
        try {
          const cachedOffline = await getOfflineSong(track);
          if (ctrl.signal.aborted || playSessionRef.current !== sessionId) return;
          if (cachedOffline && cachedOffline.blob && cachedOffline.blob.size > 4096) {
            const effDur = cachedOffline.duration || track.duration || 0;
            const blobUrl = URL.createObjectURL(cachedOffline.blob);
            const offInfo: ResolvedStreamInfo = {
              activeSource: cachedOffline.track.source || track.source,
              sourceId: cachedOffline.track.sourceId || track.sourceId,
              streamUrl: blobUrl,
              bitrate: cachedOffline.bitrate || 320,
              mime: cachedOffline.mime || 'audio/mpeg',
              container: cachedOffline.container || 'mp3',
              duration: effDur,
              artwork: cachedOffline.artworkDataUrl || normalizedTrack.artwork,
              matchedTitle: cachedOffline.track.title || track.title,
              matchedArtist: cachedOffline.track.artist || track.artist,
              wasFallback: false,
              requestedSource: track.source,
            };
            if (cachedOffline.artworkDataUrl) {
              setCurrentTrack({ ...normalizedTrack, artwork: cachedOffline.artworkDataUrl });
            }
            setStreamInfo(offInfo);
            if (effDur > 0) setDuration(effDur);
            touchOfflineSongPlayed(cachedOffline.id);

            await attachAndPlayStream(
              blobUrl,
              effDur,
              cachedOffline.container === 'fmp4' ? 'fmp4' : 'mp3',
              ctrl.signal,
              sessionId
            );
            // ObjectUrl in attachAndPlayStream needs cleanup only on next track; for mp3 container attachAndPlayStream calls cleanupObjectUrl() BEFORE assigning audio.src, so set objectUrlRef AFTER!
            if (cachedOffline.container !== 'fmp4') {
              objectUrlRef.current = blobUrl;
            } else {
              try {
                URL.revokeObjectURL(blobUrl);
              } catch {
                // ignore
              }
            }

            if (navigator.onLine) {
              window.setTimeout(() => {
                if (playSessionRef.current !== sessionId) return;
                fetch('/api/history', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ track: normalizedTrack }),
                }).catch(() => {});
                fetchAlternatives(normalizedTrack);
              }, 900);
            }

            if ('mediaSession' in navigator) {
              try {
                navigator.mediaSession.metadata = new MediaMetadata({
                  title: normalizedTrack.title,
                  artist: normalizedTrack.artist,
                  album: 'Офлайн-кэш · IZNOFY',
                  artwork: (cachedOffline.artworkDataUrl || normalizedTrack.artwork)
                    ? [{ src: cachedOffline.artworkDataUrl || normalizedTrack.artwork, sizes: '512x512', type: 'image/jpeg' }]
                    : [],
                });
              } catch {
                // ignore
              }
            }
            return;
          }
        } catch {
          // fallback to network resolve
        }
      }

      const order = fallbackOrder.filter((s) => !failedSourcesRef.current.has(s));
      const effectiveOrder = order.length > 0 ? order : fallbackOrder;
      const cacheKey = makeResolveCacheKey(track);

      try {
        const cached = !preferredSource && !skipTurbo ? sharedResolveCache.get(cacheKey) : undefined;
        let info: ResolvedStreamInfo;

        if (cached && Date.now() - cached.ts < 600_000) {
          info = cached.info;
        } else {
          const res = await fetch('/api/resolve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
              title: track.title,
              artist: track.artist,
              duration: Math.round(track.duration || 0),
              source: track.source,
              sourceId: track.sourceId,
              kind: track.kind || 'track',
              preferredSource,
              fallbackOrder: effectiveOrder,
              skipTurbo: Boolean(skipTurbo),
            }),
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.detail || 'Не удалось получить аудиопоток');
          }

          info = await res.json();
          if (!preferredSource) {
            sharedResolveCache.set(cacheKey, { info, ts: Date.now() });
          }
        }

        if (ctrl.signal.aborted || playSessionRef.current !== sessionId) return;

        setStreamInfo(info);
        const effDur = info.duration > 0 ? info.duration : track.duration || 0;
        if (effDur > 0) setDuration(effDur);

        if (info.wasFallback && onToast) {
          onToast(
            `Авто-резерв: поток запущен через ${SOURCE_META[info.activeSource]?.label || info.activeSource}`,
            'info'
          );
        }

        await attachAndPlayStream(
          info.streamUrl,
          effDur,
          info.container,
          ctrl.signal,
          sessionId,
          normalizedTrack,
          {
            mime: info.mime,
            bitrate: info.bitrate,
            artwork: info.artwork || normalizedTrack.artwork,
          }
        );

        // Defer non-critical telemetry & alternatives so /api/stream gets 100% network priority
        window.setTimeout(() => {
          if (playSessionRef.current !== sessionId) return;
          fetch('/api/history', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ track: normalizedTrack }),
          }).catch(() => {});
          fetchAlternatives(normalizedTrack);
        }, 1100);

        if ('mediaSession' in navigator) {
          try {
            navigator.mediaSession.metadata = new MediaMetadata({
              title: normalizedTrack.title,
              artist: normalizedTrack.artist,
              album: 'IZNOFY',
              artwork: normalizedTrack.artwork
                ? [{ src: normalizedTrack.artwork, sizes: '512x512', type: 'image/jpeg' }]
                : [],
            });
          } catch {
            // ignore
          }
        }
      } catch (err: unknown) {
        if ((err as Error)?.name === 'AbortError' || playSessionRef.current !== sessionId) return;
        sharedResolveCache.delete(cacheKey);

        // Step 1: If fast RU turbo CDN failed/502, immediately bypass RU turbo and resolve direct original stream
        if (!skipTurbo && !preferredSource) {
          loadAndPlay(track, undefined, startAtSec, true);
          return;
        }

        // Step 2: Try alternate audio engine from fallbackOrder
        const curSrc = preferredSource || (track.source !== 'local' ? track.source : undefined);
        if (curSrc) {
          failedSourcesRef.current.add(curSrc);
        }
        const nextEngine = fallbackOrder.find((s) => !failedSourcesRef.current.has(s));
        if (nextEngine) {
          loadAndPlay(track, nextEngine, startAtSec, true);
          return;
        }

        setIsLoading(false);
        setIsPlaying(false);
        if (onToast) {
          onToast((err as Error)?.message || 'Ошибка воспроизведения трека', 'warn');
        }
      }
    },
    [attachAndPlayStream, fallbackOrder, fetchAlternatives, onToast]
  );

  const playTrack = useCallback(
    (track: Track, newQueue?: Track[], startAtSec?: number) => {
      unlockGestureSync();
      failedSourcesRef.current.clear();
      if (newQueue && newQueue.length > 0) {
        setQueue(newQueue);
        const idx = newQueue.findIndex((t) => t.id === track.id);
        setQueueIndex(idx >= 0 ? idx : 0);
      } else {
        setQueue((prev) => {
          const existing = prev.findIndex((t) => t.id === track.id);
          if (existing >= 0) {
            setQueueIndex(existing);
            return prev;
          }
          const updated = [...prev, track];
          setQueueIndex(updated.length - 1);
          return updated;
        });
      }
      loadAndPlay(track, undefined, startAtSec);
    },
    [loadAndPlay, unlockGestureSync]
  );

  const switchSource = useCallback(
    (targetSource: AudioSource) => {
      if (!currentTrack) return;
      unlockGestureSync();
      failedSourcesRef.current.clear();
      const alt = alternatives[targetSource];
      if (alt) {
        loadAndPlay(
          {
            ...currentTrack,
            source: targetSource,
            sourceId: alt.sourceId,
          },
          targetSource
        );
      } else {
        loadAndPlay(currentTrack, targetSource);
      }
      if (onToast) {
        onToast(`Поток: ${SOURCE_META[targetSource].label}`, 'info');
      }
    },
    [alternatives, currentTrack, loadAndPlay, onToast, unlockGestureSync]
  );

  const playNext = useCallback(() => {
    if (queue.length === 0) return;
    if (repeat === 'one' && currentTrack) {
      loadAndPlay(currentTrack);
      return;
    }
    let nextIdx = queueIndex + 1;
    if (shuffle && queue.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * queue.length);
      } while (nextIdx === queueIndex);
    } else if (nextIdx >= queue.length) {
      if (onQueueEndRequestRef.current && !refillingAtEndRef.current) {
        refillingAtEndRef.current = true;
        setIsLoading(true);
        onQueueEndRequestRef.current()
          .then((more) => {
            if (more && more.length > 0) {
              const startAt = queue.length;
              setQueue((prev) => {
                const seen = new Set(prev.map((t) => t.id));
                const add = more.filter((t) => t.id && !seen.has(t.id));
                if (add.length === 0) return prev;
                return [...prev, ...add];
              });
              const firstFresh = more.find((m) => !queue.some((q) => q.id === m.id)) || more[0];
              setQueueIndex(startAt);
              failedSourcesRef.current.clear();
              loadAndPlay(firstFresh);
            } else if (repeat === 'all') {
              setQueueIndex(0);
              failedSourcesRef.current.clear();
              loadAndPlay(queue[0]);
            } else {
              setIsPlaying(false);
              setIsLoading(false);
            }
          })
          .catch(() => {
            setIsPlaying(false);
            setIsLoading(false);
          })
          .finally(() => {
            refillingAtEndRef.current = false;
          });
        return;
      }
      if (repeat === 'all') {
        nextIdx = 0;
      } else {
        setIsPlaying(false);
        return;
      }
    }
    setQueueIndex(nextIdx);
    failedSourcesRef.current.clear();
    loadAndPlay(queue[nextIdx]);
  }, [currentTrack, loadAndPlay, queue, queueIndex, repeat, shuffle]);

  const playPrev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3.5) {
      audio.currentTime = 0;
      return;
    }
    if (queue.length === 0) return;
    const prevIdx = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
    setQueueIndex(prevIdx);
    failedSourcesRef.current.clear();
    loadAndPlay(queue[prevIdx]);
  }, [loadAndPlay, queue, queueIndex]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleEnded = () => {
      if (audio.src === SILENT_WAV_DATA_URI) return;
      playNext();
    };

    const handleError = () => {
      if (!currentTrack || audio.src === SILENT_WAV_DATA_URI) return;
      const curSrc = streamInfo?.activeSource || currentTrack.source;
      failedSourcesRef.current.add(curSrc);
      const nextEngine = fallbackOrder.find((s) => !failedSourcesRef.current.has(s));
      if (nextEngine) {
        if (onToast) {
          onToast(`Переключаем на резерв: ${SOURCE_META[nextEngine].label}...`, 'warn');
        }
        loadAndPlay(currentTrack, nextEngine);
      } else {
        setIsLoading(false);
        setIsPlaying(false);
      }
    };

    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);
    return () => {
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
    };
  }, [currentTrack, fallbackOrder, loadAndPlay, onToast, playNext, streamInfo]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    unlockGestureSync();
    if (audio.paused) {
      audio.play().catch(() => {
        loadAndPlay(currentTrack);
      });
    } else {
      audio.pause();
    }
  }, [currentTrack, loadAndPlay, unlockGestureSync]);

  const seek = useCallback(
    (timeSec: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const maxDur = Math.max(
        audio.duration && Number.isFinite(audio.duration) ? audio.duration : 0,
        duration || 0,
        currentTrack?.duration || 0
      );
      const clamped = Math.max(0, maxDur > 0.5 ? Math.min(timeSec, maxDur - 0.15) : timeSec);
      setCurrentTime(clamped);
      pendingSeekRef.current = clamped;
      seekingLockUntilRef.current = Date.now() + 900;

      if (!audio.src || audio.src === SILENT_WAV_DATA_URI || audio.readyState < 1) {
        return;
      }
      try {
        audio.currentTime = clamped;
        // If browser clamped back immediately because target wasn't seekable yet, keep pendingSeekRef for canplay
        if (Math.abs(audio.currentTime - clamped) <= 1.5) {
          pendingSeekRef.current = null;
        }
      } catch {
        // will be applied by loadedmetadata / canplay handler
      }
    },
    [currentTrack?.duration, duration]
  );

  const setVolume = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    setVolumeState(clamped);
    setIsMuted(clamped === 0);
    if (audioRef.current) {
      audioRef.current.volume = clamped;
      audioRef.current.muted = clamped === 0;
    }
  }, []);

  const toggleMute = useCallback(() => {
    if (!audioRef.current) return;
    const next = !isMuted;
    setIsMuted(next);
    audioRef.current.muted = next;
  }, [isMuted]);

  const addToQueue = useCallback(
    (track: Track) => {
      setQueue((prev) => [...prev, track]);
      if (onToast) onToast(`«${track.title}» добавлен в очередь`, 'success');
    },
    [onToast]
  );

  const removeFromQueue = useCallback((idx: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  const appendQueueBatch = useCallback((moreTracks: Track[]) => {
    if (!moreTracks || moreTracks.length === 0) return;
    setQueue((prev) => {
      const seen = new Set(prev.map((t) => t.id));
      const additions = moreTracks.filter((t) => t.id && !seen.has(t.id));
      return additions.length > 0 ? [...prev, ...additions] : prev;
    });
  }, []);

  // Automatically pre-warm the next song in queue 900ms after playback begins so transitions are instant
  useEffect(() => {
    if (!isPlaying || queue.length === 0) return;
    const nextIdx = queueIndex + 1 < queue.length ? queueIndex + 1 : 0;
    const nextTrack = queue[nextIdx];
    if (!nextTrack || nextTrack.id === currentTrack?.id) return;
    const timer = window.setTimeout(() => {
      prewarmTrack(nextTrack);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [isPlaying, queue, queueIndex, currentTrack, prewarmTrack]);

  const syncUpdatedTrack = useCallback((updated: Track) => {
    setCurrentTrack((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
    setQueue((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)));
  }, []);

  return {
    analyserRef,
    currentTrack,
    streamInfo,
    alternatives,
    queue,
    queueIndex,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    volume,
    isMuted,
    shuffle,
    repeat,
    fallbackOrder,
    eqPresetId,
    eqGains,
    playbackRate,
    sleepRemainingSec,
    playTrack,
    prewarmTrack,
    switchSource,
    playNext,
    playPrev,
    togglePlay,
    seek,
    setVolume,
    toggleMute,
    setShuffle,
    setRepeat,
    setFallbackOrder,
    applyEqPreset,
    setBandGain,
    setPlaybackRate,
    setSleepTimerMinutes,
    addToQueue,
    removeFromQueue,
    appendQueueBatch,
    setOnQueueEndRequest,
    syncUpdatedTrack,
  };
}
