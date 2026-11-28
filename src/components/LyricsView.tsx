import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Edit3, Languages, Loader2, MicVocal, Music2, RotateCcw, Sparkles, X } from 'lucide-react';
import { getOfflineLyrics, saveOfflineLyrics } from '../audio/offlineCacheDb';
import { matchCuratedLyrics } from '../lyrics/curatedLyrics';
import { formatTime, LyricLine, LyricsResponse, Track } from '../types';

interface LyricsViewProps {
  currentTrack: Track | null;
  currentTime: number;
  duration?: number;
  isPlaying: boolean;
  compact?: boolean;
  revealKey?: number;
  onSeek: (sec: number) => void;
}

function parseCustomLyricsText(raw: string): LyricsResponse | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lrcRe = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$/;
  const syncedLines: LyricLine[] = [];
  for (const ln of trimmed.split('\n')) {
    const m = ln.trim().match(lrcRe);
    if (m) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const frac = m[3] ? Number(m[3]) / (m[3].length === 3 ? 1000 : m[3].length === 2 ? 100 : 10) : 0;
      syncedLines.push({ time: mins * 60 + secs + frac, text: m[4].trim() });
    }
  }
  if (syncedLines.length > 0) {
    syncedLines.sort((a, b) => a.time - b.time);
    return {
      synced: true,
      lines: syncedLines,
      plainText: syncedLines.map((x) => x.text).join('\n'),
      source: 'Пользовательский LRC',
    };
  }
  return {
    synced: false,
    lines: [],
    plainText: trimmed,
    source: 'Пользовательский текст',
  };
}

const lyricsMemCache = new Map<string, LyricsResponse>();

export const LyricsView: React.FC<LyricsViewProps> = ({
  currentTrack,
  currentTime,
  duration = 0,
  isPlaying,
  compact = false,
  revealKey = 0,
  onSeek,
}) => {
  const [data, setData] = useState<LyricsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showTranslation, setShowTranslation] = useState(true);
  const [largeFont, setLargeFont] = useState(!compact);
  const [userScrolledUntil, setUserScrolledUntil] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const trackKey = currentTrack
    ? `${currentTrack.artist.trim().toLowerCase()}::${currentTrack.title.trim().toLowerCase()}`
    : '';

  const getCustomStorageKey = (key: string) => `iznofy_custom_lyrics::${key}`;

  const fetchLyrics = async (forceRefresh = false) => {
    if (!currentTrack) return;
    const key = `${currentTrack.artist.trim().toLowerCase()}::${currentTrack.title.trim().toLowerCase()}`;

    // 1. Check user-saved custom lyrics in localStorage
    try {
      const savedCustom = localStorage.getItem(getCustomStorageKey(key));
      if (savedCustom) {
        const parsedCustom = parseCustomLyricsText(savedCustom);
        if (parsedCustom) {
          setData(parsedCustom);
          setErrorMsg(null);
          return;
        }
      }
    } catch {
      // ignore storage errors
    }

    // 2. Check built-in curated synchronized lyrics (Vanant, 40in, королинеправятвечно)
    const builtIn = matchCuratedLyrics(
      currentTrack.artist,
      currentTrack.title,
      duration || currentTrack.duration || 0
    );
    if (builtIn) {
      lyricsMemCache.set(key, builtIn);
      setData(builtIn);
      setErrorMsg(null);
      return;
    }

    if (!forceRefresh && lyricsMemCache.has(key)) {
      setData(lyricsMemCache.get(key)!);
      setErrorMsg(null);
      return;
    }

    if (!forceRefresh) {
      const offlineLyr = await getOfflineLyrics(currentTrack.artist, currentTrack.title);
      if (offlineLyr && (offlineLyr.lines?.length || offlineLyr.plainText?.trim())) {
        lyricsMemCache.set(key, offlineLyr);
        setData(offlineLyr);
        setErrorMsg(null);
        return;
      }
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams({
        title: currentTrack.title,
        artist: currentTrack.artist,
        duration: String(Math.round(currentTrack.duration || 0)),
      });
      const res = await fetch(`/api/lyrics?${qs.toString()}`);
      if (!res.ok) {
        throw new Error('Текст для этого трека пока не найден');
      }
      const parsed: LyricsResponse = await res.json();
      if ((!parsed.lines || parsed.lines.length === 0) && !parsed.plainText?.trim()) {
        setData(null);
        setErrorMsg('Для этой композиции текст не найден');
      } else {
        lyricsMemCache.set(key, parsed);
        saveOfflineLyrics(currentTrack.artist, currentTrack.title, parsed);
        setData(parsed);
      }
    } catch (e: unknown) {
      const offlineLyr = await getOfflineLyrics(currentTrack.artist, currentTrack.title);
      if (offlineLyr && (offlineLyr.lines?.length || offlineLyr.plainText?.trim())) {
        lyricsMemCache.set(key, offlineLyr);
        setData(offlineLyr);
        setErrorMsg(null);
      } else {
        setData(null);
        setErrorMsg((e as Error)?.message || 'Не удалось загрузить текст песни');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    lineRefs.current = {};
    setUserScrolledUntil(0);
    setEditing(false);
    if (!currentTrack) {
      setData(null);
      setErrorMsg(null);
      return;
    }
    fetchLyrics(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey]);

  const openEditor = () => {
    if (!currentTrack) return;
    if (data?.synced && data.lines.length > 0) {
      const formatted = data.lines
        .map((l) => {
          const m = Math.floor(l.time / 60);
          const s = (l.time % 60).toFixed(3).padStart(6, '0');
          return `[${String(m).padStart(2, '0')}:${s}] ${l.text}`;
        })
        .join('\n');
      setDraftText(formatted);
    } else {
      setDraftText(data?.plainText || '');
    }
    setEditing(true);
  };

  const saveCustomLyrics = () => {
    if (!currentTrack) return;
    const key = `${currentTrack.artist.trim().toLowerCase()}::${currentTrack.title.trim().toLowerCase()}`;
    try {
      if (!draftText.trim()) {
        localStorage.removeItem(getCustomStorageKey(key));
        setEditing(false);
        fetchLyrics(true);
        return;
      }
      localStorage.setItem(getCustomStorageKey(key), draftText.trim());
    } catch {
      // ignore
    }
    const parsed = parseCustomLyricsText(draftText);
    if (parsed) {
      setData(parsed);
      setErrorMsg(null);
    }
    setEditing(false);
  };

  const hasTranslation = useMemo(() => {
    return Boolean(
      data?.lines?.some(
        (ln) => ln.translation && ln.translation.trim().length > 0 && !/[\u4e00-\u9fff]/.test(ln.translation)
      )
    );
  }, [data]);

  // Active karaoke line index with 45ms visual lead (paired with 60fps RAF playback timer)
  const activeIdx = useMemo(() => {
    if (!data?.synced || !data.lines || data.lines.length === 0) return -1;
    const probeTime = currentTime + 0.045;
    let idx = -1;
    for (let i = 0; i < data.lines.length; i++) {
      if (probeTime >= data.lines[i].time) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [data, currentTime]);

  // Smoothly center the active lyric line inside containerRef without scrolling outer page
  useEffect(() => {
    if (!data?.synced || activeIdx < 0 || editing) return;
    if (Date.now() < userScrolledUntil) return;
    const container = containerRef.current;
    const el = lineRefs.current[activeIdx];
    if (!container || !el) return;

    const targetTop = el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }, [activeIdx, data?.synced, userScrolledUntil, editing, revealKey]);

  if (!currentTrack) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center px-6 py-12 text-white/45">
        <div className="w-12 h-12 rounded-2xl iz-glass-pill flex items-center justify-center mb-3">
          <MicVocal className="w-5 h-5 text-white/70" />
        </div>
        <p className="text-sm font-medium text-white/90 mb-1">Синхронный текст</p>
        <p className="text-xs text-white/45 max-w-xs leading-relaxed">
          Включите трек — строки будут плавно подсвечиваться в такт голосу
        </p>
      </div>
    );
  }

  const introCountdown =
    data?.synced && data.lines.length > 0 && data.lines[0].time - currentTime > 0.4
      ? Math.ceil(data.lines[0].time - currentTime)
      : 0;

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Minimalist Toolbar */}
      <div className="flex items-center justify-between gap-2 pb-2.5 mb-2 border-b border-white/[0.06] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium iz-glass-pill text-white/75">
            <Sparkles className="w-3 h-3 text-emerald-300/80" />
            <span>{data?.synced ? 'Караоке' : 'Текст'}</span>
          </span>

          {Date.now() < userScrolledUntil && data?.synced && !editing && (
            <button
              onClick={() => setUserScrolledUntil(0)}
              className="px-2.5 py-1 rounded-full bg-white/90 text-slate-950 text-[11px] font-semibold hover:bg-white transition cursor-pointer"
            >
              К текущей
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasTranslation && !editing && (
            <button
              onClick={() => setShowTranslation((v) => !v)}
              title="Перевод"
              className={`px-2.5 py-1 rounded-full text-[11px] font-medium border flex items-center gap-1 transition cursor-pointer ${
                showTranslation
                  ? 'bg-white/15 border-white/20 text-white'
                  : 'bg-white/[0.04] border-white/[0.07] text-white/50 hover:text-white'
              }`}
            >
              <Languages className="w-3.5 h-3.5" />
              {!compact && <span>Перевод</span>}
            </button>
          )}

          {!editing && (
            <button
              onClick={() => setLargeFont((v) => !v)}
              title="Размер шрифта"
              className="px-2.5 py-1 rounded-full iz-glass-pill hover:bg-white/10 text-[11px] font-medium text-white/70 hover:text-white transition cursor-pointer"
            >
              {largeFont ? 'A-' : 'A+'}
            </button>
          )}

          <button
            onClick={() => (editing ? setEditing(false) : openEditor())}
            title="Редактировать или добавить текст песни"
            className={`p-1.5 rounded-full iz-glass-pill hover:bg-white/10 transition cursor-pointer ${
              editing ? 'text-emerald-300' : 'text-white/55 hover:text-white'
            }`}
          >
            {editing ? <X className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
          </button>

          {!editing && (
            <button
              onClick={() => fetchLyrics(true)}
              title="Обновить текст"
              className="p-1.5 rounded-full iz-glass-pill hover:bg-white/10 text-white/55 hover:text-white transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Minimalist Lyrics Editor */}
      {editing ? (
        <div className="flex-1 flex flex-col gap-3 min-h-0 pt-1">
          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="Вставьте обычный текст песни или строки LRC вида [00:12.20] текст..."
            className="flex-1 w-full rounded-2xl iz-glass-input p-3.5 text-xs sm:text-sm text-white/90 placeholder:text-white/30 focus:outline-none resize-none leading-relaxed"
          />
          <div className="flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="px-4 py-1.5 rounded-full iz-glass-pill text-xs font-medium text-white/70 hover:text-white cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={saveCustomLyrics}
              className="px-4 py-1.5 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Сохранить текст</span>
            </button>
          </div>
        </div>
      ) : (
        /* Lyrics Display Body */
        <div
          ref={containerRef}
          onWheel={() => setUserScrolledUntil(Date.now() + 4500)}
          onTouchMove={() => setUserScrolledUntil(Date.now() + 4500)}
          className="relative flex-1 overflow-y-auto pr-1 scroll-smooth select-text"
        >
          {loading && (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center gap-3 text-white/55">
              <Loader2 className="w-6 h-6 animate-spin text-white/75" />
              <span className="text-xs text-white/45">
                Ищем текст для «{currentTrack.title}»...
              </span>
            </div>
          )}

          {!loading && errorMsg && (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center px-4 gap-3">
              <div className="w-11 h-11 rounded-2xl iz-glass-pill flex items-center justify-center">
                <Music2 className="w-5 h-5 text-white/50" />
              </div>
              <p className="text-xs text-white/50 max-w-xs leading-relaxed">{errorMsg}</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={openEditor}
                  className="px-3.5 py-1.5 rounded-full bg-white text-slate-950 text-xs font-semibold transition cursor-pointer"
                >
                  Добавить текст
                </button>
                <button
                  onClick={() => fetchLyrics(true)}
                  className="px-3.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/10 text-xs font-medium text-white/80 transition cursor-pointer"
                >
                  Повторить
                </button>
              </div>
            </div>
          )}

          {!loading && !errorMsg && data?.synced && data.lines.length > 0 && (
            <div key={`synced-${trackKey}-${revealKey}`} className={compact ? 'py-8 space-y-2' : 'py-16 space-y-3'}>
              {introCountdown > 0 && (
                <div className="iz-lyric-enter flex items-center gap-2.5 px-3.5 py-1.5 rounded-full iz-glass-pill w-fit mb-3">
                  <span className="flex items-center gap-1">
                    <span
                      className={`w-1.5 h-1.5 rounded-full bg-emerald-300 ${isPlaying ? 'animate-bounce' : ''}`}
                    />
                    <span
                      className={`w-1.5 h-1.5 rounded-full bg-white/80 ${isPlaying ? 'animate-bounce [animation-delay:150ms]' : ''}`}
                    />
                    <span
                      className={`w-1.5 h-1.5 rounded-full bg-teal-300 ${isPlaying ? 'animate-bounce [animation-delay:300ms]' : ''}`}
                    />
                  </span>
                  <span className="text-xs font-medium text-white/80">
                    Вступление · {introCountdown} с
                  </span>
                </div>
              )}

              {data.lines.map((line, i) => {
                const isCurrent = i === activeIdx;
                const isPast = activeIdx > i;
                const dist = activeIdx >= 0 ? Math.abs(i - activeIdx) : i;
                const userScrolling = Date.now() < userScrolledUntil;
                const depthBlur =
                  !compact && !isCurrent && !userScrolling && activeIdx >= 0 && dist >= 4
                    ? 'blur-[0.85px] hover:blur-none'
                    : '';

                const baseTextSize = compact
                  ? largeFont
                    ? 'text-lg leading-snug'
                    : 'text-sm leading-relaxed'
                  : largeFont
                    ? 'text-2xl sm:text-3xl leading-snug'
                    : 'text-lg sm:text-xl leading-relaxed';

                return (
                  <button
                    key={`${i}-${line.time}`}
                    ref={(el) => {
                      lineRefs.current[i] = el;
                    }}
                    style={{
                      animationDelay: `${Math.min(i, 12) * 26}ms`,
                      transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                    }}
                    onClick={() => {
                      setUserScrolledUntil(0);
                      onSeek(Math.max(0, line.time));
                    }}
                    className={`iz-lyric-enter group w-full text-left rounded-2xl px-3.5 py-2.5 transition-all duration-500 cursor-pointer flex items-start justify-between gap-3 origin-left ${depthBlur} ${
                      isCurrent
                        ? 'bg-white/[0.095] border border-white/[0.16] backdrop-blur-md translate-x-1.5 scale-[1.018] shadow-[0_14px_34px_-14px_rgba(52,245,166,0.22)]'
                        : 'hover:bg-white/[0.045] hover:translate-x-0.5 border border-transparent'
                    }`}
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div
                        style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
                        className={`font-semibold transition-all duration-500 break-words ${baseTextSize} ${
                          isCurrent
                            ? 'text-white drop-shadow-[0_0_24px_rgba(255,255,255,0.34)]'
                            : isPast
                              ? 'text-white/25 group-hover:text-white/75'
                              : dist <= 1
                                ? 'text-white/68 group-hover:text-white/95'
                                : 'text-white/48 group-hover:text-white/90'
                        }`}
                      >
                        {line.text || '♪ • • •'}
                      </div>
                      {showTranslation && line.translation && !/[\u4e00-\u9fff]/.test(line.translation) && (
                        <div
                          className={`text-xs sm:text-sm font-medium transition-colors ${
                            isCurrent ? 'text-emerald-200' : 'text-white/35'
                          }`}
                        >
                          {line.translation}
                        </div>
                      )}
                    </div>

                    <span
                      className={`shrink-0 mt-1 text-[10px] font-mono-num px-1.5 py-0.5 rounded-md transition-opacity ${
                        isCurrent
                          ? 'opacity-100 bg-white/15 text-white'
                          : 'opacity-0 group-hover:opacity-100 bg-white/10 text-white/70'
                      }`}
                    >
                      {formatTime(line.time)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {!loading && !errorMsg && data && (!data.synced || data.lines.length === 0) && data.plainText && (() => {
            const rawLines = data.plainText.split('\n');
            const nonEmptyIndices = rawLines
              .map((l, idx) => (l.trim() ? idx : -1))
              .filter((idx) => idx >= 0);
            const effDur = duration > 1 ? duration : currentTrack.duration || 180;
            return (
              <div key={`plain-${trackKey}-${revealKey}`} className="py-4 px-1 space-y-1.5">
                {rawLines.map((raw, idx) => {
                  const trimmed = raw.trim();
                  if (!trimmed) {
                    return <div key={idx} className="h-3" />;
                  }
                  const pos = nonEmptyIndices.indexOf(idx);
                  const estTime =
                    nonEmptyIndices.length > 1
                      ? Math.max(0, Math.round(((pos / nonEmptyIndices.length) * Math.max(10, effDur - 8)) * 10) / 10)
                      : 0;
                  return (
                    <button
                      type="button"
                      key={idx}
                      onClick={() => onSeek(estTime)}
                      style={{ animationDelay: `${Math.min(idx, 12) * 24}ms` }}
                      className={`iz-lyric-enter group w-full text-left rounded-xl px-3 py-1.5 hover:bg-white/[0.06] transition cursor-pointer flex items-start justify-between gap-3 font-medium text-white/85 hover:text-white leading-relaxed ${
                        compact
                          ? largeFont
                            ? 'text-base'
                            : 'text-sm'
                          : largeFont
                            ? 'text-xl sm:text-2xl'
                            : 'text-base sm:text-lg'
                      }`}
                    >
                      <span className="min-w-0 flex-1 break-words">{trimmed}</span>
                      <span className="shrink-0 mt-1 text-[10px] font-mono-num px-1.5 py-0.5 rounded-md opacity-0 group-hover:opacity-100 bg-white/10 text-white/70 transition-opacity">
                        {formatTime(estTime)}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
};
