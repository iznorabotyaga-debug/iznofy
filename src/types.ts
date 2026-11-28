export type AudioSource = 'ytmusic' | 'soundcloud' | 'audius' | 'local';
export type OnlineAudioSource = 'ytmusic' | 'soundcloud' | 'audius';
export type OriginPlatform = 'ytmusic' | 'spotify' | 'yandex' | 'iznofy';

export const ONLINE_SOURCES: OnlineAudioSource[] = ['ytmusic', 'soundcloud', 'audius'];

export type VibeCharacter = 'balance' | 'discovery' | 'familiar';
export type VibeEnergy = 'any' | 'drive' | 'chill' | 'dark';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  artwork: string;
  source: AudioSource;
  sourceId: string;
  fileSize?: number;
  fileFormat?: string;
  addedAt?: number;
  vibeReason?: string;
  kind?: 'track' | 'audiobook';
  category?: string;
}

export interface AudiobookShelf {
  id: string;
  title: string;
  books: Track[];
}

export interface AudiobooksHomeData {
  shelves: AudiobookShelf[];
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  originPlatform: OriginPlatform;
  originUrl?: string;
  cover: string;
  createdAt: number;
  updatedAt?: number;
  trackCount: number;
  tracks: Track[];
}

export interface QuickTransferPreset {
  id: string;
  platform: 'ytmusic' | 'spotify' | 'yandex';
  title: string;
  subtitle: string;
  url: string;
  badge: string;
  trackCount: number;
}

export interface HomeData {
  flow: Track[];
  ytTrending: Track[];
  scVibes: Track[];
  audiusGems: Track[];
  quickTransfers: QuickTransferPreset[];
}

export interface ResolvedStreamInfo {
  activeSource: AudioSource;
  sourceId: string;
  streamUrl: string;
  bitrate: number;
  mime: string;
  container?: 'fmp4' | 'mp3';
  duration: number;
  artwork: string;
  matchedTitle: string;
  matchedArtist: string;
  wasFallback: boolean;
  requestedSource: AudioSource;
}

export interface LyricLine {
  time: number;
  text: string;
  translation?: string;
}

export interface LyricsResponse {
  synced: boolean;
  lines: LyricLine[];
  plainText: string;
  source: string;
}

export interface EQPreset {
  id: string;
  name: string;
  gains: [number, number, number, number, number]; // 60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz
}

export const EQ_PRESETS: EQPreset[] = [
  { id: 'flat', name: 'Чистый Hi-Fi', gains: [0, 0, 0, 0, 0] },
  { id: 'bass', name: 'Бас-буст', gains: [7, 5, 0, 1, 2] },
  { id: 'night', name: 'Ночной драйв', gains: [5, 2, -2, 3, 5] },
  { id: 'vocal', name: 'Чистый вокал', gains: [-2, 1, 5, 4, 1] },
  { id: 'phonk', name: 'Фонк / Электро', gains: [8, 4, -1, 3, 6] },
];

export const SOURCE_META: Record<
  AudioSource,
  { label: string; shortLabel: string; badgeClass: string; dotColor: string; roleHint: string }
> = {
  ytmusic: {
    label: 'YT Music',
    shortLabel: 'YTM',
    badgeClass: 'bg-white/[0.045] text-white/75 border-white/[0.08]',
    dotColor: '#FB7185',
    roleHint: 'Основной каталог',
  },
  soundcloud: {
    label: 'SoundCloud',
    shortLabel: 'SC',
    badgeClass: 'bg-white/[0.045] text-white/75 border-white/[0.08]',
    dotColor: '#FB923C',
    roleHint: 'Ремиксы и андеграунд',
  },
  audius: {
    label: 'Audius',
    shortLabel: 'AUD',
    badgeClass: 'bg-white/[0.045] text-white/75 border-white/[0.08]',
    dotColor: '#E879F9',
    roleHint: 'Резервный движок',
  },
  local: {
    label: 'На устройстве',
    shortLabel: 'ФАЙЛ',
    badgeClass: 'bg-emerald-400/12 text-emerald-200 border-emerald-300/25',
    dotColor: '#34D399',
    roleHint: 'Локальный аудиофайл',
  },
};

export const PLATFORM_META: Record<
  OriginPlatform,
  { label: string; badgeClass: string; accent: string }
> = {
  ytmusic: {
    label: 'YT Music',
    badgeClass: 'bg-white/[0.05] text-white/80 border-white/[0.09]',
    accent: '#FF3B5C',
  },
  spotify: {
    label: 'Spotify',
    badgeClass: 'bg-white/[0.05] text-white/80 border-white/[0.09]',
    accent: '#1ED760',
  },
  yandex: {
    label: 'Яндекс Музыка',
    badgeClass: 'bg-white/[0.05] text-white/80 border-white/[0.09]',
    accent: '#FFCC00',
  },
  iznofy: {
    label: 'IZNOFY',
    badgeClass: 'bg-teal-400/15 text-teal-200 border-teal-400/30',
    accent: '#10E88A',
  },
};

export function formatTime(sec: number): string {
  if (!sec || !Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  latestTag: string;
  hasUpdate: boolean;
  checkedOk: boolean;
  platform: 'web' | 'windows' | 'android';
  canSelfInstall: boolean;
  repoUrl: string;
  releaseUrl: string;
  releaseNotes?: string;
  windowsUrl: string;
  windowsGithubUrl: string;
  windowsSize?: number;
  androidUrl: string;
  androidGithubUrl: string;
  androidSize?: number;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
