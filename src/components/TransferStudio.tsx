import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardPaste,
  FileUp,
  Link2,
  Loader2,
  Music2,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { Playlist, QuickTransferPreset } from '../types';
import {
  AudiusIcon,
  PlatformBadge,
  SoundCloudIcon,
  SpotifyIcon,
  YandexMusicIcon,
  YTMusicIcon,
} from './PlatformIcons';

interface ExtractedTrack {
  title: string;
  artist: string;
  duration?: number;
  artwork?: string;
  source?: string;
  sourceId?: string;
  id?: string;
}

interface ExtractedPreview {
  name: string;
  description: string;
  platform: 'ytmusic' | 'spotify' | 'yandex';
  originUrl: string;
  cover: string;
  tracks: ExtractedTrack[];
}

interface CommitResult {
  playlist: Playlist;
  stats: { ytmusic: number; soundcloud: number; audius: number };
  totalInput: number;
  totalMatched: number;
}

interface TransferStudioProps {
  quickPresets: QuickTransferPreset[];
  onCompleted: (playlist: Playlist, autoPlay?: boolean) => void;
  onToast: (msg: string, type?: 'info' | 'success' | 'warn') => void;
}

export const TransferStudio: React.FC<TransferStudioProps> = ({
  quickPresets,
  onCompleted,
  onToast,
}) => {
  const [platform, setPlatform] = useState<'yandex' | 'spotify' | 'ytmusic'>('yandex');
  const [url, setUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [rawText, setRawText] = useState('');
  const [showTextBox, setShowTextBox] = useState(false);
  const [assistNotice, setAssistNotice] = useState<string | null>(null);

  const [extracting, setExtracting] = useState(false);
  const [matching, setMatching] = useState(false);
  const [preview, setPreview] = useState<ExtractedPreview | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [commitResult, setCommitResult] = useState<CommitResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleUrlChange = (val: string) => {
    setUrl(val);
    const low = val.toLowerCase();
    if (low.includes('spotify.com') || low.startsWith('spotify:')) setPlatform('spotify');
    else if (low.includes('yandex.')) setPlatform('yandex');
    else if (low.includes('youtube.com') || low.includes('youtu.be')) setPlatform('ytmusic');
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setRawText(content);
      setShowTextBox(true);
      if (!customName) {
        setCustomName(file.name.replace(/\.[^.]+$/, ''));
      }
      onToast(`Файл «${file.name}» загружен — нажмите «Распознать плейлист»`, 'info');
    };
    reader.readAsText(file);
  };

  const safeReadJson = async (resp: Response) => {
    const raw = await resp.text();
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('<')) {
      throw new Error(
        `Сервер импорта вернул неожиданный ответ (HTTP ${resp.status}). Обновите приложение IZNOFY или повторите попытку.`
      );
    }
    try {
      return JSON.parse(trimmed);
    } catch {
      throw new Error('Не удалось разобрать ответ сервера при загрузке плейлиста');
    }
  };

  const runExtract = async (overridePlatform?: 'yandex' | 'spotify' | 'ytmusic', overrideUrl?: string) => {
    const targetPlatform = overridePlatform || platform;
    const targetUrl = overrideUrl !== undefined ? overrideUrl : url;

    if (!targetUrl.trim() && !rawText.trim()) {
      onToast('Вставьте ссылку на плейлист или список треков', 'warn');
      return;
    }

    setExtracting(true);
    setAssistNotice(null);
    setCommitResult(null);

    try {
      const resp = await fetch('/api/import/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: targetPlatform,
          url: targetUrl,
          rawText,
          customName,
        }),
      });
      const data = await safeReadJson(resp);
      if (!resp.ok) {
        throw new Error(data.detail || data.error || 'Ошибка чтения плейлиста');
      }

      if (data.needsPasteAssist) {
        setPlatform('yandex');
        setShowTextBox(true);
        setAssistNotice(data.message);
        setExtracting(false);
        return;
      }

      setPreview(data);
      setSelectedIndices(new Set((data.tracks || []).map((_: unknown, idx: number) => idx)));
    } catch (err: unknown) {
      onToast((err as Error).message || 'Не удалось прочитать плейлист', 'warn');
    } finally {
      setExtracting(false);
    }
  };

  const runCommit = async () => {
    if (!preview) return;
    const chosenTracks = preview.tracks.filter((_, idx) => selectedIndices.has(idx));
    if (chosenTracks.length === 0) {
      onToast('Выберите хотя бы один трек для переноса', 'warn');
      return;
    }

    setMatching(true);
    try {
      const resp = await fetch('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: preview.name,
          description: preview.description,
          platform: preview.platform,
          originUrl: preview.originUrl,
          cover: preview.cover,
          tracks: chosenTracks,
        }),
      });
      const data = await safeReadJson(resp);
      if (!resp.ok) {
        throw new Error(data.detail || data.error || 'Ошибка сопоставления треков');
      }
      setCommitResult(data);
      setPreview(null);
      onToast(`Плейлист «${data.playlist.name}» успешно перенесён в IZNOFY!`, 'success');
      onCompleted(data.playlist, false);
    } catch (err: unknown) {
      onToast((err as Error).message || 'Ошибка при переносе', 'warn');
    } finally {
      setMatching(false);
    }
  };

  const resetWizard = () => {
    setPreview(null);
    setCommitResult(null);
    setAssistNotice(null);
    setUrl('');
    setRawText('');
    setCustomName('');
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-10">
      {/* Minimalist Frosted Header */}
      <div className="rounded-3xl iz-card-glass p-6 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-white/50 mb-1">
            <Wand2 className="w-3.5 h-3.5 text-emerald-300/80" />
            <span>Импорт плейлистов</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
            Перенос из Яндекс Музыки, Spotify и YT Music
          </h1>
          <p className="text-xs sm:text-sm text-white/50 max-w-xl">
            Вставьте ссылку или текстовый список — треки автоматически сопоставятся в полном качестве.
          </p>
        </div>

        <div className="flex items-center gap-2.5 iz-glass-pill px-4 py-2.5 rounded-2xl shrink-0">
          <YandexMusicIcon className="w-5 h-5" />
          <SpotifyIcon className="w-5 h-5" />
          <YTMusicIcon className="w-5 h-5" />
          <ArrowRight className="w-3.5 h-3.5 text-white/40 mx-0.5" />
          <img src="/icon-192.png" alt="IZNOFY" className="w-6 h-6 rounded-md" />
        </div>
      </div>

      {/* Step 3: Completed Result Card */}
      {commitResult && (
        <div className="rounded-3xl iz-card-glass p-6 sm:p-7 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-2xl overflow-hidden bg-white/[0.06] border border-white/10 shrink-0">
                {commitResult.playlist.cover ? (
                  <img src={commitResult.playlist.cover} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full bg-white/10" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-1.5 text-emerald-300 text-xs font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Готово</span>
                </div>
                <h2 className="text-lg font-semibold text-white mt-0.5">{commitResult.playlist.name}</h2>
                <p className="text-xs text-white/45 mt-0.5">
                  Подключено {commitResult.totalMatched} из {commitResult.totalInput} треков
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => onCompleted(commitResult.playlist, true)}
                className="px-5 py-2 rounded-full bg-white/90 hover:bg-white text-slate-950 font-semibold text-xs sm:text-sm transition cursor-pointer"
              >
                Слушать
              </button>
              <button
                onClick={resetWizard}
                className="px-4 py-2 rounded-full iz-glass-pill hover:bg-white/10 text-white/80 text-xs sm:text-sm font-medium transition cursor-pointer"
              >
                Ещё один
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-2xl iz-glass-pill p-3.5 flex items-center gap-3">
              <YTMusicIcon className="w-5 h-5 shrink-0" />
              <div>
                <div className="text-base font-semibold text-white font-mono-num">{commitResult.stats.ytmusic}</div>
                <div className="text-[11px] text-white/45">YT Music</div>
              </div>
            </div>
            <div className="rounded-2xl iz-glass-pill p-3.5 flex items-center gap-3">
              <SoundCloudIcon className="w-5 h-5 shrink-0" />
              <div>
                <div className="text-base font-semibold text-white font-mono-num">{commitResult.stats.soundcloud}</div>
                <div className="text-[11px] text-white/45">SoundCloud</div>
              </div>
            </div>
            <div className="rounded-2xl iz-glass-pill p-3.5 flex items-center gap-3">
              <AudiusIcon className="w-5 h-5 shrink-0" />
              <div>
                <div className="text-base font-semibold text-white font-mono-num">{commitResult.stats.audius}</div>
                <div className="text-[11px] text-white/45">Audius</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Step 2: Extracted Tracklist Preview */}
      {preview && !commitResult && (
        <div className="rounded-3xl iz-card-glass p-6 border border-emerald-400/25 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
            <div className="space-y-1.5 flex-1">
              <div className="flex items-center gap-2">
                <PlatformBadge platform={preview.platform} />
                <span className="text-xs text-slate-400">
                  Выбрано {selectedIndices.size} из {preview.tracks.length} треков
                </span>
              </div>
              <input
                type="text"
                value={preview.name}
                onChange={(e) => setPreview({ ...preview, name: e.target.value })}
                className="w-full max-w-md bg-white/5 border border-white/10 rounded-xl px-3.5 py-2 text-lg font-bold text-white focus:outline-none focus:border-emerald-400/50"
              />
            </div>

            <div className="flex items-center gap-2.5">
              <button
                onClick={() => setPreview(null)}
                disabled={matching}
                className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-sm font-medium transition cursor-pointer"
              >
                Назад
              </button>
              <button
                onClick={runCommit}
                disabled={matching || selectedIndices.size === 0}
                className="px-5 py-2.5 rounded-xl iz-gradient-bg text-slate-950 font-bold text-sm flex items-center gap-2 hover:brightness-110 transition disabled:opacity-50 cursor-pointer"
              >
                {matching ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Подбираем потоки...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Перенести в IZNOFY ({selectedIndices.size})</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="max-h-96 overflow-y-auto space-y-1.5 pr-1">
            {preview.tracks.map((tr, idx) => {
              const checked = selectedIndices.has(idx);
              return (
                <div
                  key={idx}
                  onClick={() => {
                    const next = new Set(selectedIndices);
                    if (checked) next.delete(idx);
                    else next.add(idx);
                    setSelectedIndices(next);
                  }}
                  className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl cursor-pointer transition ${
                    checked ? 'bg-white/[0.05] border border-white/10' : 'opacity-45 hover:opacity-75'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-md flex items-center justify-center border ${
                      checked
                        ? 'bg-emerald-400 border-emerald-400 text-slate-950'
                        : 'border-slate-600'
                    }`}
                  >
                    {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-white truncate">{tr.title}</div>
                    <div className="text-xs text-slate-400 truncate">{tr.artist || 'Исполнитель будет определён'}</div>
                  </div>
                  {tr.source && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Прямой ID
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Step 1: Source Platform Selection & Input */}
      {!preview && !commitResult && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-3xl iz-card-glass p-6 space-y-5">
            <div>
              <label className="text-xs font-medium text-white/50">
                Источник
              </label>
              <div className="grid grid-cols-3 gap-2 mt-2">
                {[
                  { id: 'yandex' as const, name: 'Яндекс', icon: <YandexMusicIcon className="w-4 h-4" /> },
                  { id: 'spotify' as const, name: 'Spotify', icon: <SpotifyIcon className="w-4 h-4" /> },
                  { id: 'ytmusic' as const, name: 'YT Music', icon: <YTMusicIcon className="w-4 h-4" /> },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => {
                      setPlatform(tab.id);
                      setAssistNotice(null);
                    }}
                    className={`flex flex-col sm:flex-row items-center justify-center gap-2 py-2.5 px-3 rounded-2xl border text-xs sm:text-sm font-medium transition cursor-pointer ${
                      platform === tab.id
                        ? 'bg-white/[0.12] border-white/25 text-white'
                        : 'border-white/[0.07] bg-white/[0.025] text-white/55 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.name}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* URL Input */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-white/50">
                Ссылка на плейлист или альбом
              </label>
              <div className="relative">
                <Link2 className="w-4 h-4 text-white/35 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={url}
                  onChange={(e) => handleUrlChange(e.target.value)}
                  placeholder={
                    platform === 'spotify'
                      ? 'https://open.spotify.com/playlist/...'
                      : platform === 'ytmusic'
                      ? 'https://music.youtube.com/playlist?list=...'
                      : 'https://music.yandex.ru/users/.../playlists/...'
                  }
                  className="w-full iz-glass-input rounded-2xl pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-white/30 focus:outline-none"
                />
              </div>
            </div>

            {/* Custom Title */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-white/50">
                Название (необязательно)
              </label>
              <input
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Оригинальное название"
                className="w-full iz-glass-input rounded-2xl px-3.5 py-2.5 text-sm text-white placeholder:text-white/30 focus:outline-none"
              />
            </div>

            {/* Assist Banner if Yandex Geo-fence */}
            {assistNotice && (
              <div className="rounded-2xl iz-glass-pill p-4 text-xs text-amber-200/90 leading-relaxed">
                {assistNotice}
              </div>
            )}

            {/* Toggle Smart Text / CSV / M3U / Copy-Paste */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowTextBox((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-white/80 hover:text-white iz-glass-pill hover:bg-white/10 px-3 py-1.5 rounded-full transition cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 text-emerald-300/80" />
                  <span>{showTextBox ? 'Скрыть текст' : 'Вставить списком'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-white/70 hover:text-white iz-glass-pill hover:bg-white/10 px-3 py-1.5 rounded-full transition cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>Файл .CSV / .M3U / .TXT</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.csv,.m3u,.m3u8,.json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </div>

              {showTextBox && (
                <textarea
                  rows={5}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  placeholder={'Кино — Группа крови\nМолчат Дома — Судно\nThe Weeknd - Blinding Lights'}
                  className="w-full iz-glass-input rounded-2xl p-3.5 text-xs text-white/90 placeholder:text-white/30 focus:outline-none font-mono"
                />
              )}
            </div>

            <button
              onClick={() => runExtract()}
              disabled={extracting}
              className="w-full py-3 rounded-full bg-white/90 hover:bg-white text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-60 cursor-pointer"
            >
              {extracting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Чтение плейлиста...</span>
                </>
              ) : (
                <>
                  <Music2 className="w-4 h-4" />
                  <span>Продолжить</span>
                </>
              )}
            </button>
          </div>

          {/* Quick 1-Click Live Showcase Transfers */}
          <div className="rounded-3xl iz-card-glass p-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Готовые подборки</h3>
              <p className="text-xs text-white/45 mt-0.5">
                Импорт в один клик
              </p>
            </div>

            <div className="space-y-2">
              {quickPresets.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => {
                    setPlatform(preset.platform);
                    setUrl(preset.url);
                    runExtract(preset.platform, preset.url);
                  }}
                  disabled={extracting}
                  className="w-full text-left p-3.5 rounded-2xl bg-white/[0.025] hover:bg-white/[0.07] border border-white/[0.06] hover:border-white/15 transition group cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <PlatformBadge platform={preset.platform} />
                    <span className="text-[11px] font-mono-num text-white/40">
                      {preset.trackCount}
                    </span>
                  </div>
                  <div className="text-xs sm:text-sm font-medium text-white/90 group-hover:text-white mt-2 transition">
                    {preset.title}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
