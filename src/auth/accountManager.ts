import { Playlist, Track } from '../types';
import {
  bytesToHex,
  decryptVaultJson,
  deriveAccountKeys,
  deriveSlotUuid,
  deterministicCodeFromSeed,
  encryptVaultJson,
  randomBytes,
} from './cryptoVault';

export type ProfileAccent = 'emerald' | 'sky' | 'violet' | 'rose' | 'amber';

export interface UserProfile {
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string; // data:image/jpeg;base64,... or grad:emerald etc.
  accentColor: ProfileAccent;
  shareCode: string; // IZN-XXXX-XXXX
  createdAt: number;
}

export interface ArtistStatItem {
  artist: string;
  plays: number;
  seconds: number;
  artwork: string;
}

export interface TrackStatItem {
  track: Track;
  plays: number;
  seconds: number;
}

export interface ListeningStats {
  totalListenSeconds: number;
  totalPlays: number;
  artists: Record<string, ArtistStatItem>;
  tracks: Record<string, TrackStatItem>;
}

export interface SavedFriend {
  code: string;
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string;
  accentColor: ProfileAccent;
  totalListenSeconds: number;
  likedCount: number;
  playlistCount: number;
  topArtists: { artist: string; plays: number; artwork: string }[];
  addedAt: number;
}

export interface AccountVault {
  version: 1;
  updatedAt: number;
  libraryUpdatedAt?: number;
  profileUpdatedAt: number;
  profile: UserProfile;
  playlists: Playlist[];
  liked: Track[];
  history: Track[];
  dislikedIds: string[];
  deletedPlaylistIds?: Record<string, number>;
  deletedLikedIds?: Record<string, number>;
  stats: ListeningStats;
  friends: SavedFriend[];
}

export interface SavedAccountSession {
  username: string;
  displayName: string;
  avatarUrl: string;
  accentColor: ProfileAccent;
  shareCode: string;
  saltHex: string;
  authKeyHex: string;
  encKeyHex: string;
  vaultSlot: string;
  lastSyncedAt: number;
}

export interface CloudRegistrationRecord {
  v: 1;
  username: string;
  saltHex: string;
  verifierHex: string;
  vaultSlot: string;
  shareCode: string;
  createdAt: number;
}

export interface SharedProfilePayload {
  kind: 'profile';
  code: string;
  publishedAt: number;
  profile: UserProfile;
  statsSummary: {
    totalListenSeconds: number;
    totalPlays: number;
    topArtists: { artist: string; plays: number; artwork: string }[];
  };
  likedTracks: Track[];
  playlists: Playlist[];
}

export interface SharedPlaylistPayload {
  kind: 'playlist';
  code: string;
  publishedAt: number;
  owner: {
    username: string;
    displayName: string;
    avatarUrl: string;
    shareCode: string;
  };
  playlist: Playlist;
}

export type SharedLookupResult = SharedProfilePayload | SharedPlaylistPayload;

const LS_ACTIVE_USER = 'iznofy_active_account_v1';
const LS_SESSIONS = 'iznofy_saved_sessions_v1';
const LS_VAULT_PREFIX = 'iznofy_vault_cache_v1:';
const LS_GUEST_LIB = 'iznofy_guest_library_backup_v1';

export const AVATAR_GRADIENTS: { id: string; label: string; css: string }[] = [
  { id: 'grad:emerald', label: 'Изумруд', css: 'linear-gradient(135deg, #10b981 0%, #0ea5e9 100%)' },
  { id: 'grad:violet', label: 'Неон', css: 'linear-gradient(135deg, #8b5cf6 0%, #ec4899 100%)' },
  { id: 'grad:sky', label: 'Арктика', css: 'linear-gradient(135deg, #38bdf8 0%, #6366f1 100%)' },
  { id: 'grad:rose', label: 'Закат', css: 'linear-gradient(135deg, #f43f5e 0%, #fb923c 100%)' },
  { id: 'grad:amber', label: 'Золото', css: 'linear-gradient(135deg, #f59e0b 0%, #10b981 100%)' },
  { id: 'grad:cyber', label: 'Кибер', css: 'linear-gradient(135deg, #14b8a6 0%, #a855f7 100%)' },
];

export const ACCENT_STYLES: Record<
  ProfileAccent,
  { label: string; dot: string; glow: string; pill: string }
> = {
  emerald: {
    label: 'Мята',
    dot: '#34d399',
    glow: 'radial-gradient(circle at 20% 0%, rgba(52,211,153,0.28), transparent 68%)',
    pill: 'bg-emerald-400/15 text-emerald-200 border-emerald-300/30',
  },
  sky: {
    label: 'Лёд',
    dot: '#38bdf8',
    glow: 'radial-gradient(circle at 20% 0%, rgba(56,189,248,0.28), transparent 68%)',
    pill: 'bg-sky-400/15 text-sky-200 border-sky-300/30',
  },
  violet: {
    label: 'Аметист',
    dot: '#a78bfa',
    glow: 'radial-gradient(circle at 20% 0%, rgba(167,139,250,0.28), transparent 68%)',
    pill: 'bg-violet-400/15 text-violet-200 border-violet-300/30',
  },
  rose: {
    label: 'Рубин',
    dot: '#fb7185',
    glow: 'radial-gradient(circle at 20% 0%, rgba(251,113,133,0.28), transparent 68%)',
    pill: 'bg-rose-400/15 text-rose-200 border-rose-300/30',
  },
  amber: {
    label: 'Янтарь',
    dot: '#fbbf24',
    glow: 'radial-gradient(circle at 20% 0%, rgba(251,191,36,0.26), transparent 68%)',
    pill: 'bg-amber-400/15 text-amber-200 border-amber-300/30',
  },
};

export function createEmptyStats(): ListeningStats {
  return {
    totalListenSeconds: 0,
    totalPlays: 0,
    artists: {},
    tracks: {},
  };
}

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

export function validateUsername(raw: string): string | null {
  const u = normalizeUsername(raw);
  if (u.length < 3) return 'Логин должен содержать минимум 3 символа';
  if (u.length > 24) return 'Логин не должен превышать 24 символа';
  if (!/^[a-z0-9_.-]+$/.test(u)) {
    return 'Используйте латинские буквы, цифры, точку, дефис или _';
  }
  return null;
}

function stripLocalOnlyTracks(tracks: Track[], maxCount: number): Track[] {
  return (tracks || [])
    .filter((t) => t && t.source !== 'local')
    .slice(0, maxCount)
    .map((t) => {
      // Omit redundant default YT thumbnail URLs to keep 1488-track playlists compact in cloud KV
      const isDefaultYtThumb =
        t.source === 'ytmusic' &&
        t.artwork &&
        (t.artwork.includes('i.ytimg.com/vi/') ||
          t.artwork.includes('inv.nadeko.net/vi/') ||
          t.artwork.includes('/api/img?url='));
      return {
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album || '',
        duration: t.duration || 0,
        artwork: t.artwork && !t.artwork.startsWith('data:') && !isDefaultYtThumb ? t.artwork : '',
        source: t.source,
        sourceId: t.sourceId,
        ...(t.kind ? { kind: t.kind } : {}),
      };
    });
}

function sanitizePlaylistsForCloud(playlists: Playlist[]): Playlist[] {
  return (playlists || []).slice(0, 50).map((pl) => {
    const cleanTracks = stripLocalOnlyTracks(pl.tracks || [], 1488);
    return {
      ...pl,
      cover: pl.cover && !pl.cover.startsWith('data:') ? pl.cover : cleanTracks[0]?.artwork || '',
      updatedAt: pl.updatedAt || pl.createdAt || Date.now(),
      tracks: cleanTracks,
      trackCount: cleanTracks.length,
    };
  });
}

function compactStatsForCloud(stats: ListeningStats): ListeningStats {
  const topTrackEntries = Object.entries(stats?.tracks || {})
    .filter(([, item]) => item && item.track && item.track.title)
    .sort((a, b) => (b[1].plays || 0) - (a[1].plays || 0) || (b[1].seconds || 0) - (a[1].seconds || 0))
    .slice(0, 100);
  const compactTracks: Record<string, TrackStatItem> = {};
  for (const [k, item] of topTrackEntries) {
    compactTracks[k] = {
      plays: item.plays || 0,
      seconds: item.seconds || 0,
      track: {
        id: item.track.id,
        title: item.track.title,
        artist: item.track.artist,
        duration: item.track.duration || 0,
        artwork: item.track.artwork && !item.track.artwork.startsWith('data:') ? item.track.artwork : '',
        source: item.track.source,
        sourceId: item.track.sourceId,
      },
    };
  }
  const topArtistEntries = Object.entries(stats?.artists || {})
    .sort((a, b) => (b[1].seconds || 0) - (a[1].seconds || 0))
    .slice(0, 80);
  const compactArtists: Record<string, ArtistStatItem> = {};
  for (const [k, a] of topArtistEntries) {
    compactArtists[k] = {
      artist: a.artist,
      plays: a.plays || 0,
      seconds: a.seconds || 0,
      artwork: a.artwork && !a.artwork.startsWith('data:') ? a.artwork : '',
    };
  }
  return {
    totalListenSeconds: stats?.totalListenSeconds || 0,
    totalPlays: stats?.totalPlays || 0,
    artists: compactArtists,
    tracks: compactTracks,
  };
}

async function cloudKvGet(slot: string): Promise<{ found: boolean; data: string; source?: string }> {
  const res = await fetch(`/api/cloud/kv?slot=${encodeURIComponent(slot)}`);
  if (!res.ok) return { found: false, data: '' };
  const j = await res.json();
  return {
    found: Boolean(j.found && j.data),
    data: typeof j.data === 'string' ? j.data : '',
    source: j.source,
  };
}

async function cloudKvPost(slot: string, data: string): Promise<boolean> {
  try {
    const res = await fetch('/api/cloud/kv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot, data }),
    });
    if (!res.ok) return false;
    const j = await res.json();
    return Boolean(j.synced);
  } catch {
    return false;
  }
}

export async function applyBackendLibrary(lib: {
  playlists: Playlist[];
  liked: Track[];
  history: Track[];
}): Promise<void> {
  try {
    await fetch('/api/library/replace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playlists: lib.playlists || [],
        liked: lib.liked || [],
        history: (lib.history || []).slice(0, 60),
      }),
    });
  } catch {
    // ignore transient local network error
  }
}

export function saveGuestLibrarySnapshot(lib: {
  playlists: Playlist[];
  liked: Track[];
  history: Track[];
}): void {
  try {
    localStorage.setItem(LS_GUEST_LIB, JSON.stringify(lib));
  } catch {
    // ignore quota
  }
}

export function loadGuestLibrarySnapshot(): {
  playlists: Playlist[];
  liked: Track[];
  history: Track[];
} {
  try {
    const raw = localStorage.getItem(LS_GUEST_LIB);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        playlists: Array.isArray(p.playlists) ? p.playlists : [],
        liked: Array.isArray(p.liked) ? p.liked : [],
        history: Array.isArray(p.history) ? p.history : [],
      };
    }
  } catch {
    // ignore
  }
  return { playlists: [], liked: [], history: [] };
}

export function getSavedSessions(): SavedAccountSession[] {
  try {
    const raw = localStorage.getItem(LS_SESSIONS);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function upsertSavedSession(session: SavedAccountSession): void {
  const existing = getSavedSessions().filter((s) => s.username !== session.username);
  const next = [session, ...existing].slice(0, 8);
  try {
    localStorage.setItem(LS_SESSIONS, JSON.stringify(next));
    localStorage.setItem(LS_ACTIVE_USER, session.username);
  } catch {
    // ignore
  }
}

export function removeSavedSession(username: string): void {
  const u = normalizeUsername(username);
  const next = getSavedSessions().filter((s) => s.username !== u);
  try {
    localStorage.setItem(LS_SESSIONS, JSON.stringify(next));
    if (localStorage.getItem(LS_ACTIVE_USER) === u) {
      localStorage.removeItem(LS_ACTIVE_USER);
    }
  } catch {
    // ignore
  }
}

export function clearActiveSessionFlag(): void {
  try {
    localStorage.removeItem(LS_ACTIVE_USER);
  } catch {
    // ignore
  }
}

export function getActiveSavedSession(): SavedAccountSession | null {
  try {
    const active = localStorage.getItem(LS_ACTIVE_USER);
    if (!active) return null;
    return getSavedSessions().find((s) => s.username === active) || null;
  } catch {
    return null;
  }
}

export function saveLocalVaultCache(username: string, vault: AccountVault): void {
  try {
    localStorage.setItem(LS_VAULT_PREFIX + normalizeUsername(username), JSON.stringify(vault));
  } catch {
    // ignore quota
  }
}

export function loadLocalVaultCache(username: string): AccountVault | null {
  try {
    const raw = localStorage.getItem(LS_VAULT_PREFIX + normalizeUsername(username));
    if (!raw) return null;
    return JSON.parse(raw) as AccountVault;
  } catch {
    return null;
  }
}

export function mergeVaults(a: AccountVault, b: AccountVault): AccountVault {
  const aLibTs = a.libraryUpdatedAt || a.updatedAt || 0;
  const bLibTs = b.libraryUpdatedAt || b.updatedAt || 0;
  const newer = bLibTs >= aLibTs ? b : a;
  const older = bLibTs >= aLibTs ? a : b;
  const profNewer = (b.profileUpdatedAt || b.updatedAt) >= (a.profileUpdatedAt || a.updatedAt) ? b : a;

  // Merge deletedPlaylistIds tombstones (keep newest timestamp per id)
  const deletedPlaylistIds: Record<string, number> = {};
  for (const [id, ts] of Object.entries(older.deletedPlaylistIds || {})) {
    deletedPlaylistIds[id] = Math.max(deletedPlaylistIds[id] || 0, Number(ts) || 0);
  }
  for (const [id, ts] of Object.entries(newer.deletedPlaylistIds || {})) {
    deletedPlaylistIds[id] = Math.max(deletedPlaylistIds[id] || 0, Number(ts) || 0);
  }

  // Merge deletedLikedIds tombstones
  const deletedLikedIds: Record<string, number> = {};
  for (const [id, ts] of Object.entries(older.deletedLikedIds || {})) {
    deletedLikedIds[id] = Math.max(deletedLikedIds[id] || 0, Number(ts) || 0);
  }
  for (const [id, ts] of Object.entries(newer.deletedLikedIds || {})) {
    deletedLikedIds[id] = Math.max(deletedLikedIds[id] || 0, Number(ts) || 0);
  }

  // Union liked tracks, honoring unlikes from the newer library snapshot
  const olderLibTs = Math.min(aLibTs, bLibTs);
  const seenLiked = new Set<string>();
  const mergedLiked: Track[] = [];
  for (const t of [...(newer.liked || []), ...(older.liked || [])]) {
    if (!t || !t.id || seenLiked.has(t.id)) continue;
    const delAt = deletedLikedIds[t.id] || 0;
    const inNewer = (newer.liked || []).some((nt) => nt.id === t.id);
    if (!inNewer && delAt >= olderLibTs) {
      // Unliked on the newer device -> do not resurrect!
      continue;
    }
    seenLiked.add(t.id);
    mergedLiked.push(t);
  }

  // Merge playlists by id using per-playlist updatedAt + deletion tombstones!
  const plMap = new Map<string, Playlist>();
  const allPlCandidates = [...(older.playlists || []), ...(newer.playlists || [])];
  for (const pl of allPlCandidates) {
    if (!pl || !pl.id) continue;
    const plTs = pl.updatedAt || pl.createdAt || 0;
    const delAt = deletedPlaylistIds[pl.id] || 0;
    if (delAt > plTs) {
      // Deleted after last edit -> drop it on both devices!
      plMap.delete(pl.id);
      continue;
    }
    const existing = plMap.get(pl.id);
    if (!existing) {
      plMap.set(pl.id, pl);
      continue;
    }
    const exTs = existing.updatedAt || existing.createdAt || 0;
    if (pl.updatedAt && existing.updatedAt) {
      plMap.set(pl.id, pl.updatedAt >= existing.updatedAt ? pl : existing);
    } else if (plTs !== exTs) {
      plMap.set(pl.id, plTs >= exTs ? pl : existing);
    } else {
      // Same timestamp -> union tracks without duplicates
      const seenT = new Set<string>();
      const combinedTracks: Track[] = [];
      for (const tr of [...(pl.tracks || []), ...(existing.tracks || [])]) {
        if (tr?.id && !seenT.has(tr.id)) {
          seenT.add(tr.id);
          combinedTracks.push(tr);
        }
      }
      plMap.set(pl.id, {
        ...(pl.tracks?.length >= existing.tracks?.length ? pl : existing),
        tracks: combinedTracks,
        trackCount: combinedTracks.length,
      });
    }
  }
  const mergedPlaylists = Array.from(plMap.values()).sort(
    (x, y) => (y.createdAt || 0) - (x.createdAt || 0)
  );

  // Union history
  const seenHist = new Set<string>();
  const mergedHistory: Track[] = [];
  for (const t of [...(newer.history || []), ...(older.history || [])]) {
    if (t && t.id && !seenHist.has(t.id)) {
      seenHist.add(t.id);
      mergedHistory.push(t);
      if (mergedHistory.length >= 60) break;
    }
  }

  // Merge listening stats (take max per artist/track so cross-device listening accumulates cleanly)
  const artists: Record<string, ArtistStatItem> = { ...(older.stats?.artists || {}) };
  for (const [k, item] of Object.entries(newer.stats?.artists || {})) {
    const prev = artists[k];
    if (!prev || item.seconds >= prev.seconds || item.plays >= prev.plays) {
      artists[k] = {
        artist: item.artist || prev?.artist || k,
        plays: Math.max(prev?.plays || 0, item.plays || 0),
        seconds: Math.max(prev?.seconds || 0, item.seconds || 0),
        artwork: item.artwork || prev?.artwork || '',
      };
    }
  }

  const tracks: Record<string, TrackStatItem> = { ...(older.stats?.tracks || {}) };
  for (const [k, item] of Object.entries(newer.stats?.tracks || {})) {
    const prev = tracks[k];
    if (!prev || item.seconds >= prev.seconds || item.plays >= prev.plays) {
      tracks[k] = {
        track: item.track || prev.track,
        plays: Math.max(prev?.plays || 0, item.plays || 0),
        seconds: Math.max(prev?.seconds || 0, item.seconds || 0),
      };
    }
  }

  const calcSec = Object.values(tracks).reduce((s, x) => s + (x.seconds || 0), 0);
  const calcPlays = Object.values(tracks).reduce((s, x) => s + (x.plays || 0), 0);
  const totalListenSeconds = Math.max(
    newer.stats?.totalListenSeconds || 0,
    older.stats?.totalListenSeconds || 0,
    calcSec
  );
  const totalPlays = Math.max(
    newer.stats?.totalPlays || 0,
    older.stats?.totalPlays || 0,
    calcPlays
  );

  // Union saved friends
  const friendMap = new Map<string, SavedFriend>();
  for (const f of [...(older.friends || []), ...(newer.friends || [])]) {
    if (f && f.code) friendMap.set(f.code, f);
  }

  const dislikes = Array.from(
    new Set([...(newer.dislikedIds || []), ...(older.dislikedIds || [])])
  ).slice(-250);

  // Keep max 100 recent tombstones
  const trimTombstones = (rec: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(rec)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 100)
    );

  return {
    version: 1,
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
    libraryUpdatedAt: Math.max(aLibTs, bLibTs),
    profileUpdatedAt: Math.max(a.profileUpdatedAt || 0, b.profileUpdatedAt || 0),
    profile: profNewer.profile,
    playlists: mergedPlaylists,
    liked: mergedLiked.slice(0, 1488),
    history: mergedHistory,
    dislikedIds: dislikes,
    deletedPlaylistIds: trimTombstones(deletedPlaylistIds),
    deletedLikedIds: trimTombstones(deletedLikedIds),
    stats: {
      totalListenSeconds,
      totalPlays,
      artists,
      tracks,
    },
    friends: Array.from(friendMap.values()),
  };
}

export async function registerAccount(params: {
  username: string;
  password: string;
  displayName: string;
  bio?: string;
  avatarUrl?: string;
  accentColor?: ProfileAccent;
  initialPlaylists?: Playlist[];
  initialLiked?: Track[];
  initialHistory?: Track[];
  initialDislikes?: string[];
}): Promise<{ session: SavedAccountSession; vault: AccountVault; cloudSynced: boolean }> {
  const errMsg = validateUsername(params.username);
  if (errMsg) throw new Error(errMsg);
  if (!params.password || params.password.length < 4) {
    throw new Error('Пароль должен содержать минимум 4 символа');
  }

  const username = normalizeUsername(params.username);
  const regSlot = deriveSlotUuid('iznofy-reg-v2', username);

  // Check if username is already registered
  const existingReg = await cloudKvGet(regSlot);
  if (existingReg.found && existingReg.data) {
    try {
      const parsed = JSON.parse(existingReg.data) as CloudRegistrationRecord;
      if (parsed && parsed.username === username && parsed.verifierHex) {
        throw new Error(`Логин @${username} уже занят. Войдите со своим паролем или выберите другой.`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('уже занят')) throw e;
    }
  }

  const saltHex = bytesToHex(randomBytes(16));
  const keys = deriveAccountKeys(params.password, saltHex);
  const shareCode = deterministicCodeFromSeed('IZN', `${username}:${keys.authKeyHex.slice(0, 24)}`);
  const now = Date.now();

  const regRecord: CloudRegistrationRecord = {
    v: 1,
    username,
    saltHex,
    verifierHex: keys.verifierHex,
    vaultSlot: keys.vaultSlot,
    shareCode,
    createdAt: now,
  };

  const profile: UserProfile = {
    username,
    displayName: (params.displayName || username).trim().slice(0, 36) || username,
    bio: (params.bio || 'Слушаю любимую музыку в IZNOFY').trim().slice(0, 140),
    avatarUrl: params.avatarUrl || AVATAR_GRADIENTS[0].id,
    accentColor: params.accentColor || 'emerald',
    shareCode,
    createdAt: now,
  };

  const vault: AccountVault = {
    version: 1,
    updatedAt: now,
    profileUpdatedAt: now,
    profile,
    playlists: sanitizePlaylistsForCloud(params.initialPlaylists || []),
    liked: stripLocalOnlyTracks(params.initialLiked || [], 1488),
    history: stripLocalOnlyTracks(params.initialHistory || [], 60),
    dislikedIds: (params.initialDislikes || []).slice(-200),
    stats: createEmptyStats(),
    friends: [],
  };

  const encrypted = encryptVaultJson(keys.encKeyHex, JSON.stringify(vault));
  const [regOk, vaultOk] = await Promise.all([
    cloudKvPost(regSlot, JSON.stringify(regRecord)),
    cloudKvPost(keys.vaultSlot, encrypted),
  ]);

  // Also publish initial public profile card so share code works immediately!
  await publishPublicProfileCard(vault).catch(() => {});

  const session: SavedAccountSession = {
    username,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl,
    accentColor: profile.accentColor,
    shareCode,
    saltHex,
    authKeyHex: keys.authKeyHex,
    encKeyHex: keys.encKeyHex,
    vaultSlot: keys.vaultSlot,
    lastSyncedAt: now,
  };

  saveLocalVaultCache(username, vault);
  upsertSavedSession(session);
  await applyBackendLibrary({
    playlists: vault.playlists,
    liked: vault.liked,
    history: vault.history,
  });

  return { session, vault, cloudSynced: regOk && vaultOk };
}

export async function loginAccount(params: {
  username: string;
  password: string;
}): Promise<{ session: SavedAccountSession; vault: AccountVault; source: string }> {
  const username = normalizeUsername(params.username);
  if (!username) throw new Error('Введите логин аккаунта');
  if (!params.password) throw new Error('Введите пароль');

  const regSlot = deriveSlotUuid('iznofy-reg-v2', username);
  const regResp = await cloudKvGet(regSlot);
  if (!regResp.found || !regResp.data) {
    throw new Error(`Аккаунт @${username} не найден. Проверьте логин или зарегистрируйтесь.`);
  }

  let reg: CloudRegistrationRecord;
  try {
    reg = JSON.parse(regResp.data) as CloudRegistrationRecord;
  } catch {
    throw new Error('Ошибка чтения профиля из облака');
  }

  const keys = deriveAccountKeys(params.password, reg.saltHex);
  if (keys.verifierHex !== reg.verifierHex) {
    throw new Error('Неверный пароль. Проверьте раскладку и попробуйте снова.');
  }

  const vaultResp = await cloudKvGet(reg.vaultSlot || keys.vaultSlot);
  let remoteVault: AccountVault | null = null;
  if (vaultResp.found && vaultResp.data) {
    const plain = decryptVaultJson(keys.encKeyHex, vaultResp.data);
    remoteVault = JSON.parse(plain) as AccountVault;
  }

  const localCached = loadLocalVaultCache(username);
  let vault: AccountVault;
  if (remoteVault && localCached) {
    vault = mergeVaults(localCached, remoteVault);
  } else if (remoteVault) {
    vault = remoteVault;
  } else if (localCached) {
    vault = localCached;
  } else {
    const now = Date.now();
    vault = {
      version: 1,
      updatedAt: now,
      profileUpdatedAt: now,
      profile: {
        username,
        displayName: username,
        bio: '',
        avatarUrl: AVATAR_GRADIENTS[0].id,
        accentColor: 'emerald',
        shareCode: reg.shareCode || deterministicCodeFromSeed('IZN', username),
        createdAt: reg.createdAt || now,
      },
      playlists: [],
      liked: [],
      history: [],
      dislikedIds: [],
      stats: createEmptyStats(),
      friends: [],
    };
  }

  const session: SavedAccountSession = {
    username,
    displayName: vault.profile.displayName,
    avatarUrl: vault.profile.avatarUrl,
    accentColor: vault.profile.accentColor || 'emerald',
    shareCode: vault.profile.shareCode,
    saltHex: reg.saltHex,
    authKeyHex: keys.authKeyHex,
    encKeyHex: keys.encKeyHex,
    vaultSlot: reg.vaultSlot || keys.vaultSlot,
    lastSyncedAt: Date.now(),
  };

  saveLocalVaultCache(username, vault);
  upsertSavedSession(session);
  await applyBackendLibrary({
    playlists: vault.playlists,
    liked: vault.liked,
    history: vault.history,
  });

  return { session, vault, source: vaultResp.source || 'cloud' };
}

export async function pushVaultToCloud(
  session: SavedAccountSession,
  vault: AccountVault
): Promise<boolean> {
  const prepared: AccountVault = {
    ...vault,
    playlists: sanitizePlaylistsForCloud(vault.playlists),
    liked: stripLocalOnlyTracks(vault.liked, 1488),
    history: stripLocalOnlyTracks(vault.history, 60),
    stats: compactStatsForCloud(vault.stats),
  };
  saveLocalVaultCache(session.username, prepared);
  const updatedSession: SavedAccountSession = {
    ...session,
    displayName: prepared.profile.displayName,
    avatarUrl: prepared.profile.avatarUrl,
    accentColor: prepared.profile.accentColor,
    shareCode: prepared.profile.shareCode,
    lastSyncedAt: Date.now(),
  };
  upsertSavedSession(updatedSession);

  const encrypted = encryptVaultJson(session.encKeyHex, JSON.stringify(prepared));
  const ok = await cloudKvPost(session.vaultSlot, encrypted);
  // Keep public share card fresh in background
  publishPublicProfileCard(prepared).catch(() => {});
  return ok;
}

function playlistsSignature(pls: Playlist[]): string {
  return (pls || [])
    .map((p) => `${p.id}:${p.name}:${p.updatedAt || p.createdAt || 0}:${(p.tracks || []).map((t) => t.id).join(',')}`)
    .join('|');
}

export async function pullAndMergeFromCloud(
  session: SavedAccountSession,
  currentVault: AccountVault
): Promise<{ vault: AccountVault; updatedFromCloud: boolean }> {
  const resp = await cloudKvGet(session.vaultSlot);
  if (!resp.found || !resp.data) {
    return { vault: currentVault, updatedFromCloud: false };
  }
  try {
    const plain = decryptVaultJson(session.encKeyHex, resp.data);
    const remote = JSON.parse(plain) as AccountVault;
    const merged = mergeVaults(currentVault, remote);
    const changed =
      playlistsSignature(merged.playlists) !== playlistsSignature(currentVault.playlists) ||
      merged.liked.map((t) => t.id).join(',') !== currentVault.liked.map((t) => t.id).join(',') ||
      (remote.profileUpdatedAt || 0) > (currentVault.profileUpdatedAt || 0);
    saveLocalVaultCache(session.username, merged);
    if (changed) {
      await applyBackendLibrary({
        playlists: merged.playlists,
        liked: merged.liked,
        history: merged.history,
      });
    }
    return { vault: merged, updatedFromCloud: changed };
  } catch {
    return { vault: currentVault, updatedFromCloud: false };
  }
}

export async function forcePullVaultFromCloud(
  session: SavedAccountSession
): Promise<AccountVault | null> {
  const resp = await cloudKvGet(session.vaultSlot);
  if (!resp.found || !resp.data) return null;
  const plain = decryptVaultJson(session.encKeyHex, resp.data);
  const remote = JSON.parse(plain) as AccountVault;
  saveLocalVaultCache(session.username, remote);
  await applyBackendLibrary({
    playlists: remote.playlists || [],
    liked: remote.liked || [],
    history: remote.history || [],
  });
  return remote;
}

export function normalizeShareCode(input: string): string {
  const raw = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.startsWith('IZN') && raw.length >= 11) {
    const body = raw.slice(3, 11);
    return `IZN-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  }
  if (raw.startsWith('IZP') && raw.length >= 11) {
    const body = raw.slice(3, 11);
    return `IZP-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  }
  if (raw.length === 8) {
    return `IZN-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  }
  return input.trim().toUpperCase();
}

export function computeTopArtists(
  stats: ListeningStats,
  liked: Track[],
  limit = 6
): { artist: string; plays: number; seconds: number; artwork: string }[] {
  const map = new Map<string, { artist: string; plays: number; seconds: number; artwork: string }>();
  for (const item of Object.values(stats?.artists || {})) {
    if (!item?.artist) continue;
    map.set(item.artist.toLowerCase(), { ...item });
  }
  // Enrich with liked artists if user hasn't accumulated many plays yet
  for (const tr of liked || []) {
    const name = (tr.artist || '').split(',')[0].trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = map.get(key);
    if (!cur) {
      map.set(key, { artist: name, plays: 1, seconds: tr.duration || 180, artwork: tr.artwork || '' });
    } else if (!cur.artwork && tr.artwork) {
      cur.artwork = tr.artwork;
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.seconds - a.seconds || b.plays - a.plays)
    .slice(0, limit);
}

export function computeTopTracks(stats: ListeningStats, limit = 6): TrackStatItem[] {
  return Object.values(stats?.tracks || {})
    .filter((x) => x && x.track && x.track.title)
    .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
    .slice(0, limit);
}

export async function publishPublicProfileCard(vault: AccountVault): Promise<string> {
  const code = normalizeShareCode(vault.profile.shareCode);
  const slot = deriveSlotUuid('iznofy-share-v1', code);
  const topArtists = computeTopArtists(vault.stats, vault.liked, 6).map((a) => ({
    artist: a.artist,
    plays: a.plays,
    artwork: a.artwork,
  }));

  const payload: SharedProfilePayload = {
    kind: 'profile',
    code,
    publishedAt: Date.now(),
    profile: vault.profile,
    statsSummary: {
      totalListenSeconds: vault.stats?.totalListenSeconds || 0,
      totalPlays: vault.stats?.totalPlays || 0,
      topArtists,
    },
    likedTracks: stripLocalOnlyTracks(vault.liked || [], 30),
    playlists: sanitizePlaylistsForCloud(vault.playlists || []).slice(0, 12),
  };

  await cloudKvPost(slot, JSON.stringify(payload));
  return code;
}

export async function publishSharedPlaylist(
  playlist: Playlist,
  owner?: UserProfile | null
): Promise<string> {
  const ownerTag = owner?.username || 'guest';
  const code = deterministicCodeFromSeed('IZP', `${ownerTag}:${playlist.id}:${playlist.name}`);
  const slot = deriveSlotUuid('iznofy-share-v1', code);

  const cleanTracks = stripLocalOnlyTracks(playlist.tracks || [], 150);
  const payload: SharedPlaylistPayload = {
    kind: 'playlist',
    code,
    publishedAt: Date.now(),
    owner: {
      username: owner?.username || 'iznofy_user',
      displayName: owner?.displayName || 'Слушатель IZNOFY',
      avatarUrl: owner?.avatarUrl || AVATAR_GRADIENTS[0].id,
      shareCode: owner?.shareCode || '',
    },
    playlist: {
      ...playlist,
      tracks: cleanTracks,
      trackCount: cleanTracks.length,
    },
  };

  const ok = await cloudKvPost(slot, JSON.stringify(payload));
  if (!ok) {
    // Still cached locally; warn only if completely empty
  }
  return code;
}

export async function lookupShareCode(rawInput: string): Promise<SharedLookupResult> {
  const cleaned = rawInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const candidates: string[] = [];

  if (cleaned.startsWith('IZN') && cleaned.length >= 11) {
    const b = cleaned.slice(3, 11);
    candidates.push(`IZN-${b.slice(0, 4)}-${b.slice(4, 8)}`);
  } else if (cleaned.startsWith('IZP') && cleaned.length >= 11) {
    const b = cleaned.slice(3, 11);
    candidates.push(`IZP-${b.slice(0, 4)}-${b.slice(4, 8)}`);
  } else if (cleaned.length === 8) {
    candidates.push(`IZN-${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`);
    candidates.push(`IZP-${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`);
  } else {
    candidates.push(normalizeShareCode(rawInput));
  }

  for (const code of candidates) {
    const slot = deriveSlotUuid('iznofy-share-v1', code);
    const resp = await cloudKvGet(slot);
    if (resp.found && resp.data) {
      try {
        const parsed = JSON.parse(resp.data) as SharedLookupResult;
        if (parsed && (parsed.kind === 'profile' || parsed.kind === 'playlist')) {
          return parsed;
        }
      } catch {
        // continue
      }
    }
  }

  throw new Error('Код не найден. Проверьте правильность кода (например IZN-XXXX-XXXX или IZP-XXXX-XXXX).');
}

export async function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Неподдерживаемый формат изображения'));
      img.onload = () => {
        const size = 192;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas недоступен'));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function formatListenDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec || 0));
  if (sec < 60) return `${sec} сек`;
  const totalMin = Math.floor(sec / 60);
  if (totalMin < 60) return `${totalMin} мин`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
}
