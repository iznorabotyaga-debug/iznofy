import React, { useRef, useState } from 'react';
import {
  Camera,
  Check,
  Cloud,
  Copy,
  Disc3,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FolderHeart,
  Heart,
  KeyRound,
  Loader2,
  LogOut,
  Music2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  ACCENT_STYLES,
  AVATAR_GRADIENTS,
  AccountVault,
  ProfileAccent,
  SavedAccountSession,
  SavedFriend,
  SharedLookupResult,
  SharedPlaylistPayload,
  SharedProfilePayload,
  compressAvatarFile,
  computeTopArtists,
  computeTopTracks,
  formatListenDuration,
  lookupShareCode,
  publishPublicProfileCard,
  publishSharedPlaylist,
} from '../auth/accountManager';
import { normalizeArtworkUrl } from '../audio/turboPrewarm';
import { Playlist, Track } from '../types';
import { TrackRow } from './TrackRow';

export const UserAvatar: React.FC<{
  avatarUrl?: string;
  name?: string;
  sizeClass?: string;
  textClass?: string;
}> = ({ avatarUrl, name = 'IZ', sizeClass = 'w-10 h-10', textClass = 'text-sm' }) => {
  const grad = AVATAR_GRADIENTS.find((g) => g.id === avatarUrl);
  const initials =
    name
      .trim()
      .replace(/^@+/, '')
      .slice(0, 2)
      .toUpperCase() || 'IZ';

  if (avatarUrl && avatarUrl.startsWith('data:image/')) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        className={`${sizeClass} rounded-full object-cover shrink-0 border border-white/15`}
      />
    );
  }

  const bg = grad ? grad.css : AVATAR_GRADIENTS[0].css;
  return (
    <div
      style={{ background: bg }}
      className={`${sizeClass} rounded-full flex items-center justify-center font-bold text-white shadow-inner shrink-0 border border-white/20 select-none ${textClass}`}
    >
      {initials}
    </div>
  );
};

interface AccountHubViewProps {
  session: SavedAccountSession | null;
  vault: AccountVault | null;
  savedSessions: SavedAccountSession[];
  syncStatus: 'idle' | 'syncing' | 'synced' | 'offline';
  playlists: Playlist[];
  likedTracks: Track[];
  likedIds: Set<string>;
  currentTrack: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  onRegister: (params: {
    username: string;
    password: string;
    displayName: string;
    bio: string;
    avatarUrl: string;
    accentColor: ProfileAccent;
    importGuestLibrary: boolean;
  }) => Promise<void>;
  onLogin: (username: string, password: string) => Promise<void>;
  onSwitchSession: (target: SavedAccountSession) => Promise<void>;
  onRemoveSavedSession: (username: string) => void;
  onLogout: () => Promise<void>;
  onManualSync: () => Promise<void>;
  onForcePullFromCloud?: () => Promise<void>;
  onUpdateProfile: (patch: {
    displayName: string;
    bio: string;
    avatarUrl: string;
    accentColor: ProfileAccent;
  }) => Promise<void>;
  onSaveFriend: (friend: SavedFriend) => void;
  onRemoveFriend: (code: string) => void;
  onImportSharedPlaylist: (pl: Playlist, authorHandle?: string) => Promise<void>;
  onPlayTrack: (track: Track, context: Track[]) => void;
  onToggleLike: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onLaunchVibe: (focusArtist?: string) => void;
  onOpenArtist: (artist: string) => void;
  pushToast: (msg: string, type?: 'info' | 'success' | 'warn') => void;
}

export const AccountHubView: React.FC<AccountHubViewProps> = ({
  session,
  vault,
  savedSessions,
  syncStatus,
  playlists,
  likedTracks,
  likedIds,
  currentTrack,
  isPlaying,
  isLoading,
  onRegister,
  onLogin,
  onSwitchSession,
  onRemoveSavedSession,
  onLogout,
  onManualSync,
  onForcePullFromCloud,
  onUpdateProfile,
  onSaveFriend,
  onRemoveFriend,
  onImportSharedPlaylist,
  onPlayTrack,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onLaunchVibe,
  onOpenArtist,
  pushToast,
}) => {
  // Auth form states
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('Слушаю любимую музыку в IZNOFY');
  const [avatarUrl, setAvatarUrl] = useState<string>(AVATAR_GRADIENTS[0].id);
  const [accentColor, setAccentColor] = useState<ProfileAccent>('emerald');
  const [importGuestLib, setImportGuestLib] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Logged-in tabs & profile editing
  const [subTab, setSubTab] = useState<'overview' | 'friends' | 'devices'>('overview');
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editAvatar, setEditAvatar] = useState('');
  const [editAccent, setEditAccent] = useState<ProfileAccent>('emerald');
  const [savingProfile, setSavingProfile] = useState(false);

  // Friend / Playlist code lookup & sharing
  const [friendCodeInput, setFriendCodeInput] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState<SharedLookupResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sharingPlId, setSharingPlId] = useState<string | null>(null);

  const regAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const editAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const quickAvatarInputRef = useRef<HTMLInputElement | null>(null);

  const copyText = async (txt: string, key: string, toastMsg: string) => {
    try {
      await navigator.clipboard.writeText(txt);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedKey(key);
    pushToast(toastMsg, 'success');
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      if (authMode === 'login') {
        await onLogin(username, password);
      } else {
        await onRegister({
          username,
          password,
          displayName: displayName.trim() || username.trim(),
          bio,
          avatarUrl,
          accentColor,
          importGuestLibrary: importGuestLib,
        });
      }
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Не удалось выполнить вход');
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePickAvatar = async (
    file: File | undefined,
    setter: (dataUrl: string) => void,
    autoSaveInVault = false
  ) => {
    if (!file) return;
    try {
      const compressed = await compressAvatarFile(file);
      setter(compressed);
      if (autoSaveInVault && vault) {
        await onUpdateProfile({
          displayName: vault.profile.displayName,
          bio: vault.profile.bio,
          avatarUrl: compressed,
          accentColor: vault.profile.accentColor,
        });
        pushToast('Аватарка обновлена и синхронизирована', 'success');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Не удалось обработать фото', 'warn');
    }
  };

  const openEditModal = () => {
    if (!vault) return;
    setEditName(vault.profile.displayName);
    setEditBio(vault.profile.bio);
    setEditAvatar(vault.profile.avatarUrl);
    setEditAccent(vault.profile.accentColor || 'emerald');
    setEditOpen(true);
  };

  const handleSaveProfileEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await onUpdateProfile({
        displayName: editName.trim() || vault?.profile.username || 'Слушатель',
        bio: editBio.trim(),
        avatarUrl: editAvatar,
        accentColor: editAccent,
      });
      setEditOpen(false);
      pushToast('Профиль обновлён', 'success');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleLookupCode = async (rawCode?: string) => {
    const q = (rawCode ?? friendCodeInput).trim();
    if (!q) return;
    setLookupBusy(true);
    try {
      const res = await lookupShareCode(q);
      setLookupResult(res);
      if (rawCode) setFriendCodeInput(rawCode);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Код не найден', 'warn');
    } finally {
      setLookupBusy(false);
    }
  };

  const handleShareMyProfile = async () => {
    if (!vault) return;
    const liveVault: AccountVault = {
      ...vault,
      playlists,
      liked: likedTracks,
    };
    const code = await publishPublicProfileCard(liveVault);
    const shareText = `Мой профиль в IZNOFY: ${vault.profile.displayName} (@${vault.profile.username}) — введи код ${code} во вкладке «Аккаунт -> Друзья»!`;
    await copyText(shareText, 'profile-share', `Код профиля ${code} скопирован!`);
  };

  const handleSharePlaylistCode = async (pl: Playlist) => {
    setSharingPlId(pl.id);
    try {
      const code = await publishSharedPlaylist(pl, vault?.profile || null);
      await copyText(
        code,
        `pl-${pl.id}`,
        `Код плейлиста ${code} скопирован — отправьте другу!`
      );
    } catch {
      pushToast('Не удалось создать код плейлиста', 'warn');
    } finally {
      setSharingPlId(null);
    }
  };

  const handleExportAccountBackup = () => {
    if (!vault) return;
    const snapshot = {
      iznofyBackupVersion: 1,
      exportedAt: new Date().toISOString(),
      profile: vault.profile,
      playlists,
      liked: likedTracks,
      stats: vault.stats,
      friends: vault.friends,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `IZNOFY_${vault.profile.username}_backup.iznofy.json`;
    a.click();
    pushToast('Резервная копия профиля сохранена', 'success');
  };

  const renderLookupCard = (res: SharedLookupResult) => {
    if (res.kind === 'playlist') {
      const sp = res as SharedPlaylistPayload;
      const pl = sp.playlist;
      return (
        <div className="iz-card-glass rounded-3xl p-5 border border-emerald-400/25 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              {pl.cover ? (
                <img
                  src={normalizeArtworkUrl(pl.cover)}
                  alt=""
                  className="w-16 h-16 rounded-2xl object-cover shrink-0 border border-white/10"
                />
              ) : (
                <div className="w-16 h-16 rounded-2xl bg-white/5 flex items-center justify-center shrink-0">
                  <Disc3 className="w-7 h-7 text-emerald-300/70" />
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[11px] text-emerald-300 font-medium">
                  <span>Общий плейлист • {sp.code}</span>
                </div>
                <h4 className="text-lg font-semibold text-white truncate">{pl.name}</h4>
                <div className="flex items-center gap-2 text-xs text-white/55 mt-0.5">
                  <UserAvatar
                    avatarUrl={sp.owner.avatarUrl}
                    name={sp.owner.displayName}
                    sizeClass="w-4 h-4"
                    textClass="text-[9px]"
                  />
                  <span>
                    от {sp.owner.displayName} (@{sp.owner.username}) • {pl.tracks.length} треков
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {pl.tracks.length > 0 && (
                <button
                  onClick={() => onPlayTrack(pl.tracks[0], pl.tracks)}
                  className="px-4 py-2 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center gap-1.5 hover:bg-white/90 transition cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-slate-950" />
                  <span>Слушать</span>
                </button>
              )}
              <button
                onClick={() => onImportSharedPlaylist(pl, sp.owner.username)}
                className="px-4 py-2 rounded-full bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-300/35 text-emerald-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Добавить себе</span>
              </button>
            </div>
          </div>

          {pl.tracks.length > 0 && (
            <div className="max-h-72 overflow-y-auto space-y-0.5 pr-1">
              {pl.tracks.slice(0, 40).map((tr, i) => (
                <TrackRow
                  key={`${tr.id}-${i}`}
                  track={tr}
                  index={i}
                  isActive={currentTrack?.id === tr.id}
                  isPlaying={isPlaying}
                  isLoading={isLoading}
                  isLiked={likedIds.has(tr.id)}
                  playlists={playlists}
                  onPlay={() => onPlayTrack(tr, pl.tracks)}
                  onToggleLike={onToggleLike}
                  onAddToQueue={onAddToQueue}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))}
            </div>
          )}
        </div>
      );
    }

    const fp = res as SharedProfilePayload;
    const isAlreadyFriend = Boolean(vault?.friends?.some((f) => f.code === fp.code));
    const friendAccent = ACCENT_STYLES[fp.profile.accentColor || 'emerald'];

    return (
      <div
        className="iz-card-glass rounded-3xl p-5 sm:p-6 border border-white/12 space-y-5 relative overflow-hidden"
        style={{ backgroundImage: friendAccent.glow }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <UserAvatar
              avatarUrl={fp.profile.avatarUrl}
              name={fp.profile.displayName}
              sizeClass="w-16 h-16"
              textClass="text-xl"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg sm:text-xl font-semibold text-white truncate">
                  {fp.profile.displayName}
                </h3>
                <span className="text-xs text-white/45 font-mono-num">@{fp.profile.username}</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono-num bg-white/[0.07] text-white/75 border border-white/10">
                  {fp.code}
                </span>
              </div>
              {fp.profile.bio && (
                <p className="text-xs text-white/65 mt-1 line-clamp-2">{fp.profile.bio}</p>
              )}
              <div className="flex flex-wrap items-center gap-3 mt-2 text-[11px] text-white/55">
                <span>В эфире: {formatListenDuration(fp.statsSummary.totalListenSeconds)}</span>
                <span>•</span>
                <span>Избранное: {fp.likedTracks.length}</span>
                <span>•</span>
                <span>Плейлистов: {fp.playlists.length}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {fp.statsSummary.topArtists.length > 0 && (
              <button
                onClick={() => onLaunchVibe(fp.statsSummary.topArtists[0].artist)}
                className="px-4 py-2 rounded-full bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-300/35 text-emerald-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Включить вайб друга</span>
              </button>
            )}
            {vault && fp.profile.username !== vault.profile.username && (
              <button
                onClick={() => {
                  if (isAlreadyFriend) {
                    onRemoveFriend(fp.code);
                  } else {
                    onSaveFriend({
                      code: fp.code,
                      username: fp.profile.username,
                      displayName: fp.profile.displayName,
                      bio: fp.profile.bio,
                      avatarUrl: fp.profile.avatarUrl,
                      accentColor: fp.profile.accentColor || 'emerald',
                      totalListenSeconds: fp.statsSummary.totalListenSeconds,
                      likedCount: fp.likedTracks.length,
                      playlistCount: fp.playlists.length,
                      topArtists: fp.statsSummary.topArtists.slice(0, 3),
                      addedAt: Date.now(),
                    });
                  }
                }}
                className={`px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                  isAlreadyFriend
                    ? 'bg-white/12 text-white border border-white/20'
                    : 'bg-white text-slate-950 hover:bg-white/90'
                }`}
              >
                {isAlreadyFriend ? (
                  <>
                    <UserCheck className="w-3.5 h-3.5 text-emerald-300" />
                    <span>В друзьях</span>
                  </>
                ) : (
                  <>
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Добавить в друзья</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Friend Top Artists */}
        {fp.statsSummary.topArtists.length > 0 && (
          <div>
            <div className="text-[11px] uppercase tracking-wider text-white/40 mb-2">
              Любимые артисты @{fp.profile.username}
            </div>
            <div className="flex flex-wrap gap-2">
              {fp.statsSummary.topArtists.map((a) => (
                <button
                  key={a.artist}
                  onClick={() => onOpenArtist(a.artist)}
                  className="px-3 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-xs text-white/85 flex items-center gap-2 transition cursor-pointer"
                >
                  {a.artwork && (
                    <img
                      src={normalizeArtworkUrl(a.artwork)}
                      alt=""
                      className="w-4 h-4 rounded-full object-cover"
                    />
                  )}
                  <span>{a.artist}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Friend Public Playlists */}
        {fp.playlists.length > 0 && (
          <div>
            <div className="text-[11px] uppercase tracking-wider text-white/40 mb-2.5">
              Плейлисты друга ({fp.playlists.length})
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {fp.playlists.map((pl) => (
                <div
                  key={pl.id}
                  className="p-3 rounded-2xl bg-white/[0.04] border border-white/[0.07] flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {pl.cover ? (
                      <img
                        src={normalizeArtworkUrl(pl.cover)}
                        alt=""
                        className="w-11 h-11 rounded-xl object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                        <FolderHeart className="w-5 h-5 text-white/35" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">{pl.name}</div>
                      <div className="text-[11px] text-white/45">{pl.tracks.length} треков</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {pl.tracks.length > 0 && (
                      <button
                        onClick={() => onPlayTrack(pl.tracks[0], pl.tracks)}
                        title="Слушать"
                        className="p-2 rounded-full bg-white text-slate-950 hover:bg-white/90 transition cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-slate-950" />
                      </button>
                    )}
                    <button
                      onClick={() => onImportSharedPlaylist(pl, fp.profile.username)}
                      title="Сохранить плейлист себе"
                      className="px-2.5 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-[11px] text-white/85 flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Себе</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Friend Liked Tracks */}
        {fp.likedTracks.length > 0 && (
          <div>
            <div className="text-[11px] uppercase tracking-wider text-white/40 mb-2">
              Избранные треки друга
            </div>
            <div className="max-h-64 overflow-y-auto space-y-0.5 pr-1">
              {fp.likedTracks.slice(0, 15).map((tr, idx) => (
                <TrackRow
                  key={`${tr.id}-${idx}`}
                  track={tr}
                  index={idx}
                  isActive={currentTrack?.id === tr.id}
                  isPlaying={isPlaying}
                  isLoading={isLoading}
                  isLiked={likedIds.has(tr.id)}
                  playlists={playlists}
                  onPlay={() => onPlayTrack(tr, fp.likedTracks)}
                  onToggleLike={onToggleLike}
                  onAddToQueue={onAddToQueue}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  // ==================== GUEST / AUTH SCREEN ====================
  if (!session || !vault) {
    return (
      <div className="max-w-4xl mx-auto space-y-6 pb-8">
        {/* Hero Glass Card */}
        <div
          className="iz-card-glass rounded-3xl p-6 sm:p-8 border border-white/[0.08] relative overflow-hidden"
          style={{
            backgroundImage:
              'radial-gradient(circle at 15% 0%, rgba(52,245,166,0.18), transparent 60%), radial-gradient(circle at 85% 100%, rgba(56,189,248,0.15), transparent 60%)',
          }}
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
            {/* Left Info Column */}
            <div className="lg:col-span-5 space-y-4">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-400/12 border border-emerald-300/25 text-emerald-200 text-[11px] font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Облачный E2E-аккаунт ПК ↔ Android</span>
              </div>

              <h1 className="text-2xl sm:text-3xl font-semibold text-white leading-tight">
                Твоя музыка, статистика и друзья на любом устройстве
              </h1>
              <p className="text-xs sm:text-sm text-white/60 leading-relaxed">
                Создай аккаунт за 10 секунд — без почты, телефона и VPN. Войди под тем же логином на
                Windows (`.exe`) и Android (`.apk`), чтобы мгновенно синхронизировать «Избранное»,
                плейлисты, «По вайбу» и делиться профилем с друзьями.
              </p>

              <div className="space-y-2.5 pt-1">
                {[
                  {
                    icon: Cloud,
                    title: 'Сквозное E2E-шифрование',
                    desc: 'Пароль шифрует медиатеку ключом ChaCha20-256 прямо на устройстве',
                  },
                  {
                    icon: Sparkles,
                    title: 'Личная статистика и аватарка',
                    desc: 'Часы прослушивания, топ артистов, загрузка своего фото',
                  },
                  {
                    icon: Users,
                    title: 'Обмен профилем и плейлистами',
                    desc: 'Отправляй друзьям короткий код IZN-... или IZP-... в один клик',
                  },
                ].map((f) => {
                  const Icon = f.icon;
                  return (
                    <div
                      key={f.title}
                      className="flex items-start gap-3 p-3 rounded-2xl bg-white/[0.035] border border-white/[0.06]"
                    >
                      <Icon className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                      <div>
                        <div className="text-xs font-semibold text-white/90">{f.title}</div>
                        <div className="text-[11px] text-white/45 mt-0.5">{f.desc}</div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Saved Accounts on This Device */}
              {savedSessions.length > 0 && (
                <div className="pt-2 space-y-2">
                  <div className="text-[11px] uppercase tracking-wider text-white/40">
                    Сохранённые аккаунты на устройстве
                  </div>
                  <div className="space-y-1.5">
                    {savedSessions.map((s) => (
                      <div
                        key={s.username}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-2xl iz-glass-pill"
                      >
                        <button
                          type="button"
                          onClick={() => onSwitchSession(s)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <UserAvatar
                            avatarUrl={s.avatarUrl}
                            name={s.displayName}
                            sizeClass="w-8 h-8"
                            textClass="text-xs"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {s.displayName}
                            </div>
                            <div className="text-[10px] text-white/45 truncate">@{s.username}</div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSwitchSession(s)}
                          className="px-3 py-1 rounded-full bg-white text-slate-950 text-[11px] font-semibold cursor-pointer"
                        >
                          Войти
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveSavedSession(s.username)}
                          title="Удалить с этого устройства"
                          className="p-1.5 rounded-full text-white/35 hover:text-rose-300 transition cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Login / Register Form */}
            <div className="lg:col-span-7 iz-glass-popover rounded-3xl p-5 sm:p-6 border border-white/10">
              <div className="flex p-1 rounded-full bg-white/[0.05] border border-white/[0.07] mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setAuthError(null);
                  }}
                  className={`flex-1 py-2 rounded-full text-xs font-semibold transition cursor-pointer ${
                    authMode === 'login' ? 'bg-white text-slate-950' : 'text-white/65 hover:text-white'
                  }`}
                >
                  Войти в аккаунт
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('register');
                    setAuthError(null);
                  }}
                  className={`flex-1 py-2 rounded-full text-xs font-semibold transition cursor-pointer ${
                    authMode === 'register'
                      ? 'bg-white text-slate-950'
                      : 'text-white/65 hover:text-white'
                  }`}
                >
                  Регистрация
                </button>
              </div>

              <form onSubmit={handleAuthSubmit} className="space-y-4">
                {authMode === 'register' && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 pb-2 border-b border-white/[0.06]">
                    <div className="relative group self-start">
                      <UserAvatar
                        avatarUrl={avatarUrl}
                        name={displayName || username || 'IZ'}
                        sizeClass="w-16 h-16"
                        textClass="text-lg"
                      />
                      <button
                        type="button"
                        onClick={() => regAvatarInputRef.current?.click()}
                        className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition cursor-pointer"
                        title="Загрузить своё фото"
                      >
                        <Camera className="w-5 h-5 text-white" />
                      </button>
                      <input
                        ref={regAvatarInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handlePickAvatar(e.target.files?.[0], setAvatarUrl)}
                      />
                    </div>

                    <div className="space-y-2 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => regAvatarInputRef.current?.click()}
                          className="px-3 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-[11px] font-medium text-white/85 flex items-center gap-1.5 cursor-pointer"
                        >
                          <Upload className="w-3 h-3 text-emerald-300" />
                          <span>Загрузить фото</span>
                        </button>
                        <div className="flex items-center gap-1.5">
                          {AVATAR_GRADIENTS.map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() => setAvatarUrl(g.id)}
                              style={{ background: g.css }}
                              title={g.label}
                              className={`w-5 h-5 rounded-full transition cursor-pointer ${
                                avatarUrl === g.id ? 'ring-2 ring-white scale-110' : 'opacity-70 hover:opacity-100'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                      <p className="text-[11px] text-white/40">
                        Фото автоматически сожмётся и синхронизируется между ПК и телефоном
                      </p>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-white/55 mb-1">
                      Логин (@username)
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="например vanant_fan"
                      className="w-full iz-glass-input rounded-2xl px-3.5 py-2.5 text-sm text-white placeholder:text-white/30 focus:outline-none"
                    />
                  </div>

                  {authMode === 'register' ? (
                    <div>
                      <label className="block text-[11px] text-white/55 mb-1">
                        Никнейм в профиле
                      </label>
                      <input
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Как вас называть"
                        className="w-full iz-glass-input rounded-2xl px-3.5 py-2.5 text-sm text-white placeholder:text-white/30 focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-white/55 mb-1">Пароль</label>
                      <div className="relative">
                        <input
                          type={showPwd ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Ваш пароль"
                          className="w-full iz-glass-input rounded-2xl pl-3.5 pr-10 py-2.5 text-sm text-white placeholder:text-white/30 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPwd((v) => !v)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-white/45 hover:text-white cursor-pointer"
                        >
                          {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {authMode === 'register' && (
                  <>
                    <div>
                      <label className="block text-[11px] text-white/55 mb-1">
                        Пароль для шифрования и входа (минимум 4 символа)
                      </label>
                      <div className="relative">
                        <input
                          type={showPwd ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Придумайте надёжный пароль"
                          className="w-full iz-glass-input rounded-2xl pl-3.5 pr-10 py-2.5 text-sm text-white placeholder:text-white/30 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPwd((v) => !v)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-white/45 hover:text-white cursor-pointer"
                        >
                          {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-white/55 mb-1">
                        Статус / О себе
                      </label>
                      <input
                        type="text"
                        maxLength={140}
                        value={bio}
                        onChange={(e) => setBio(e.target.value)}
                        placeholder="Любимый жанр, цитата из песни или вайб..."
                        className="w-full iz-glass-input rounded-2xl px-3.5 py-2 text-xs text-white placeholder:text-white/30 focus:outline-none"
                      />
                    </div>

                    <label className="flex items-center gap-2.5 text-xs text-white/75 cursor-pointer select-none pt-1">
                      <input
                        type="checkbox"
                        checked={importGuestLib}
                        onChange={(e) => setImportGuestLib(e.target.checked)}
                        className="rounded accent-emerald-400"
                      />
                      <span>
                        Перенести текущие плейлисты ({playlists.length}) и Избранное (
                        {likedTracks.length}) в новый аккаунт
                      </span>
                    </label>
                  </>
                )}

                {authError && (
                  <div className="px-3.5 py-2.5 rounded-2xl bg-rose-500/15 border border-rose-400/30 text-xs text-rose-200">
                    {authError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full py-3 rounded-full bg-white hover:bg-white/90 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
                >
                  {authBusy ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        {authMode === 'login'
                          ? 'Расшифровка облачного профиля...'
                          : 'Создание зашифрованного аккаунта...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <KeyRound className="w-4 h-4" />
                      <span>
                        {authMode === 'login' ? 'Войти и синхронизировать' : 'Создать аккаунт'}
                      </span>
                    </>
                  )}
                </button>
              </form>
            </div>
          </div>
        </div>

        {/* Friend / Playlist Share Code Opener works even before login! */}
        <div className="iz-card-glass rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <Users className="w-4 h-4 text-emerald-300" />
                <span>Открыть профиль или плейлист друга по коду</span>
              </h2>
              <p className="text-xs text-white/45 mt-0.5">
                Вставьте код друга (например IZN-XXXX-XXXX или IZP-XXXX-XXXX), чтобы послушать его музыку
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleLookupCode();
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={friendCodeInput}
              onChange={(e) => setFriendCodeInput(e.target.value)}
              placeholder="Код профиля IZN-... или плейлиста IZP-..."
              className="flex-1 iz-glass-input rounded-full px-4 py-2 text-xs sm:text-sm text-white placeholder:text-white/35 focus:outline-none font-mono-num"
            />
            <button
              type="submit"
              disabled={lookupBusy || !friendCodeInput.trim()}
              className="px-5 py-2 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center gap-1.5 hover:bg-white/90 transition cursor-pointer disabled:opacity-40"
            >
              {lookupBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Search className="w-3.5 h-3.5" />
              )}
              <span>Открыть</span>
            </button>
          </form>

          {lookupResult && renderLookupCard(lookupResult)}
        </div>
      </div>
    );
  }

  // ==================== LOGGED IN ACCOUNT HUB ====================
  const accent = ACCENT_STYLES[vault.profile.accentColor || 'emerald'];
  const topArtists = computeTopArtists(vault.stats, likedTracks, 6);
  const topTracks = computeTopTracks(vault.stats, 6);
  const maxArtistSec = Math.max(1, ...topArtists.map((a) => a.seconds));

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      {/* Edit Profile Modal */}
      {editOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProfileEdit}
            className="w-full max-w-md rounded-3xl iz-glass-popover p-6 space-y-4 border border-white/15"
          >
            <h3 className="text-base font-semibold text-white">Настройка профиля</h3>

            <div className="flex items-center gap-4">
              <div className="relative group">
                <UserAvatar
                  avatarUrl={editAvatar}
                  name={editName || vault.profile.username}
                  sizeClass="w-16 h-16"
                  textClass="text-lg"
                />
                <button
                  type="button"
                  onClick={() => editAvatarInputRef.current?.click()}
                  className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition cursor-pointer"
                >
                  <Camera className="w-5 h-5 text-white" />
                </button>
                <input
                  ref={editAvatarInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handlePickAvatar(e.target.files?.[0], setEditAvatar)}
                />
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => editAvatarInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-xs text-white/90 flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-300" />
                  <span>Загрузить своё фото</span>
                </button>
                <div className="flex items-center gap-1.5">
                  {AVATAR_GRADIENTS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setEditAvatar(g.id)}
                      style={{ background: g.css }}
                      className={`w-5 h-5 rounded-full cursor-pointer ${
                        editAvatar === g.id ? 'ring-2 ring-white scale-110' : 'opacity-70'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-white/55 mb-1">Отображаемое имя</label>
              <input
                type="text"
                maxLength={36}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full iz-glass-input rounded-2xl px-3.5 py-2.5 text-sm text-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] text-white/55 mb-1">Статус / О себе</label>
              <input
                type="text"
                maxLength={140}
                value={editBio}
                onChange={(e) => setEditBio(e.target.value)}
                placeholder="Ваш музыкальный вайб..."
                className="w-full iz-glass-input rounded-2xl px-3.5 py-2 text-xs text-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] text-white/55 mb-1.5">Акцент профиля</label>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(ACCENT_STYLES) as ProfileAccent[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setEditAccent(key)}
                    className={`px-3 py-1 rounded-full text-xs border flex items-center gap-1.5 cursor-pointer ${
                      editAccent === key
                        ? ACCENT_STYLES[key].pill
                        : 'iz-glass-pill text-white/60 border-transparent'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: ACCENT_STYLES[key].dot }}
                    />
                    <span>{ACCENT_STYLES[key].label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="px-4 py-2 rounded-full iz-glass-pill text-xs text-white/70 hover:text-white cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={savingProfile}
                className="px-5 py-2 rounded-full bg-white text-slate-950 text-xs font-semibold cursor-pointer"
              >
                {savingProfile ? 'Сохранение...' : 'Сохранить'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Profile Banner Card */}
      <div
        className="iz-card-glass rounded-3xl p-6 sm:p-7 border border-white/[0.09] relative overflow-hidden"
        style={{ backgroundImage: accent.glow }}
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="flex items-center gap-4 sm:gap-5 min-w-0">
            <div className="relative group shrink-0">
              <UserAvatar
                avatarUrl={vault.profile.avatarUrl}
                name={vault.profile.displayName}
                sizeClass="w-20 h-20 sm:w-24 sm:h-24"
                textClass="text-2xl"
              />
              <button
                type="button"
                onClick={() => quickAvatarInputRef.current?.click()}
                title="Обновить аватарку"
                className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition cursor-pointer"
              >
                <Camera className="w-6 h-6 text-white" />
              </button>
              <input
                ref={quickAvatarInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => handlePickAvatar(e.target.files?.[0], setEditAvatar, true)}
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold text-white truncate">
                  {vault.profile.displayName}
                </h1>
                <span className="text-xs font-mono-num text-white/50">
                  @{vault.profile.username}
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-medium border flex items-center gap-1 ${accent.pill}`}
                >
                  <Cloud className="w-3 h-3" />
                  <span>
                    {syncStatus === 'syncing'
                      ? 'Синхронизация...'
                      : syncStatus === 'offline'
                        ? 'Локально (офлайн)'
                        : 'Облако E2E активно'}
                  </span>
                </span>
              </div>

              {vault.profile.bio && (
                <p className="text-xs sm:text-sm text-white/65 max-w-xl">{vault.profile.bio}</p>
              )}

              {/* Share Code Pill */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  onClick={() =>
                    copyText(
                      vault.profile.shareCode,
                      'my-code',
                      `Код профиля ${vault.profile.shareCode} скопирован`
                    )
                  }
                  className="px-3 py-1 rounded-full iz-glass-pill hover:bg-white/12 text-[11px] font-mono-num text-white/85 flex items-center gap-1.5 cursor-pointer"
                  title="Нажмите, чтобы скопировать код вашего профиля для друзей"
                >
                  <span className="text-white/45 font-sans">Код друга:</span>
                  <span className="font-semibold text-emerald-300">{vault.profile.shareCode}</span>
                  {copiedKey === 'my-code' ? (
                    <Check className="w-3 h-3 text-emerald-300" />
                  ) : (
                    <Copy className="w-3 h-3 text-white/45" />
                  )}
                </button>

                <button
                  onClick={handleShareMyProfile}
                  className="px-3 py-1 rounded-full bg-white text-slate-950 hover:bg-white/90 text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Share2 className="w-3 h-3" />
                  <span>Поделиться профилем</span>
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={onManualSync}
              disabled={syncStatus === 'syncing'}
              title="Объединить и синхронизировать с облаком прямо сейчас"
              className="px-3.5 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs text-white/85 flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-emerald-300 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
              />
              <span>Синхр.</span>
            </button>

            {onForcePullFromCloud && (
              <button
                onClick={onForcePullFromCloud}
                disabled={syncStatus === 'syncing'}
                title="Загрузить точную копию плейлистов и лайков из облака"
                className="px-3 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs text-white/80 flex items-center gap-1.5 transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-sky-300" />
                <span className="hidden sm:inline">Из облака</span>
              </button>
            )}

            <button
              onClick={openEditModal}
              className="px-3.5 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs text-white/85 flex items-center gap-1.5 transition cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Изменить</span>
            </button>

            <button
              onClick={onLogout}
              title="Выйти из аккаунта на этом устройстве"
              className="p-2 rounded-full iz-glass-pill hover:bg-rose-500/20 text-white/60 hover:text-rose-200 transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-navigation Pills */}
        <div className="flex flex-wrap items-center gap-2 mt-6 pt-4 border-t border-white/[0.07]">
          {[
            { id: 'overview' as const, label: 'Статистика и вайб', icon: Sparkles },
            {
              id: 'friends' as const,
              label: `Друзья и коды${vault.friends.length ? ` (${vault.friends.length})` : ''}`,
              icon: Users,
            },
            { id: 'devices' as const, label: 'ПК ↔ Android и бэкап', icon: ShieldCheck },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id)}
                className={`px-4 py-1.5 rounded-full text-xs font-medium flex items-center gap-2 transition cursor-pointer ${
                  active
                    ? 'bg-white text-slate-950 font-semibold'
                    : 'iz-glass-pill text-white/65 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ==================== TAB 1: OVERVIEW & LISTENING STATS ==================== */}
      {subTab === 'overview' && (
        <div className="space-y-6">
          {/* 4 Glass Metric Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="iz-card-glass rounded-3xl p-4 sm:p-5">
              <div className="text-[11px] text-white/45">Время с музыкой</div>
              <div className="text-xl sm:text-2xl font-semibold text-white mt-1 font-mono-num">
                {formatListenDuration(vault.stats?.totalListenSeconds || 0)}
              </div>
              <div className="text-[11px] text-emerald-300/80 mt-1">Живой счётчик эфира</div>
            </div>

            <div className="iz-card-glass rounded-3xl p-4 sm:p-5">
              <div className="text-[11px] text-white/45">Прослушано треков</div>
              <div className="text-xl sm:text-2xl font-semibold text-white mt-1 font-mono-num">
                {vault.stats?.totalPlays || 0}
              </div>
              <div className="text-[11px] text-white/40 mt-1">На всех устройствах</div>
            </div>

            <div className="iz-card-glass rounded-3xl p-4 sm:p-5">
              <div className="text-[11px] text-white/45">В «Избранном»</div>
              <div className="text-xl sm:text-2xl font-semibold text-white mt-1 font-mono-num">
                {likedTracks.length}
              </div>
              <div className="text-[11px] text-rose-300/80 mt-1 flex items-center gap-1">
                <Heart className="w-3 h-3 fill-rose-400 text-rose-400" />
                <span>Основа волны «По вайбу»</span>
              </div>
            </div>

            <div className="iz-card-glass rounded-3xl p-4 sm:p-5">
              <div className="text-[11px] text-white/45">Мои плейлисты</div>
              <div className="text-xl sm:text-2xl font-semibold text-white mt-1 font-mono-num">
                {playlists.length}
              </div>
              <div className="text-[11px] text-sky-300/80 mt-1">Доступны по коду IZP</div>
            </div>
          </div>

          {/* Personal Account Vibe Wave Banner */}
          <div className="iz-card-glass rounded-3xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-emerald-400/20">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-emerald-400/15 border border-emerald-300/30 flex items-center justify-center shrink-0">
                <Sparkles className="w-6 h-6 text-emerald-300" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-semibold text-white">
                  Персональная волна «По вайбу» для @{vault.profile.username}
                </h3>
                <p className="text-xs text-white/50 mt-0.5">
                  Подбирает поток на основе ваших {likedTracks.length} любимых треков и истории прослушиваний
                </p>
              </div>
            </div>
            <button
              onClick={() => onLaunchVibe()}
              className="px-5 py-2.5 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center justify-center gap-2 hover:bg-white/90 transition cursor-pointer shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-slate-950" />
              <span>Включить мой вайб</span>
            </button>
          </div>

          {/* Top Artists & Top Tracks */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 iz-card-glass rounded-3xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Топ артистов профиля</h3>
                <span className="text-[11px] text-white/40">По времени и лайкам</span>
              </div>

              {topArtists.length === 0 ? (
                <div className="py-8 text-center text-xs text-white/40">
                  Включите пару любимых песен или нажмите ♥ — здесь появится ваш личный чарт артистов
                </div>
              ) : (
                <div className="space-y-3">
                  {topArtists.map((a, idx) => {
                    const pct = Math.max(12, Math.round((a.seconds / maxArtistSec) * 100));
                    return (
                      <button
                        key={a.artist}
                        onClick={() => onOpenArtist(a.artist)}
                        className="w-full text-left group cursor-pointer"
                      >
                        <div className="flex items-center justify-between text-xs mb-1">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-[11px] font-mono-num text-white/35 w-4">
                              {idx + 1}
                            </span>
                            {a.artwork ? (
                              <img
                                src={normalizeArtworkUrl(a.artwork)}
                                alt=""
                                className="w-7 h-7 rounded-full object-cover shrink-0"
                              />
                            ) : (
                              <div className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center shrink-0">
                                <Music2 className="w-3.5 h-3.5 text-white/50" />
                              </div>
                            )}
                            <span className="font-medium text-white/90 group-hover:text-emerald-300 truncate transition">
                              {a.artist}
                            </span>
                          </div>
                          <span className="text-[11px] text-white/45 font-mono-num shrink-0 ml-2">
                            {formatListenDuration(a.seconds)}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden ml-6">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{ width: `${pct}%`, backgroundColor: accent.dot }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="lg:col-span-7 iz-card-glass rounded-3xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Самые прослушиваемые треки</h3>
                <span className="text-[11px] text-white/40">Личный репит</span>
              </div>

              {topTracks.length === 0 ? (
                <div className="py-8 text-center text-xs text-white/40">
                  Слушайте треки в IZNOFY — здесь соберутся песни, которые вы включаете чаще всего
                </div>
              ) : (
                <div className="space-y-0.5">
                  {topTracks.map((item, idx) => (
                    <TrackRow
                      key={item.track.id}
                      track={item.track}
                      index={idx}
                      isActive={currentTrack?.id === item.track.id}
                      isPlaying={isPlaying}
                      isLoading={isLoading}
                      isLiked={likedIds.has(item.track.id)}
                      playlists={playlists}
                      onPlay={() =>
                        onPlayTrack(
                          item.track,
                          topTracks.map((x) => x.track)
                        )
                      }
                      onToggleLike={onToggleLike}
                      onAddToQueue={onAddToQueue}
                      onAddToPlaylist={onAddToPlaylist}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: FRIENDS & SHARE CODES ==================== */}
      {subTab === 'friends' && (
        <div className="space-y-6">
          {/* Lookup Friend or Playlist by Code */}
          <div className="iz-card-glass rounded-3xl p-5 sm:p-6 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-white flex items-center gap-2">
                <Search className="w-4 h-4 text-emerald-300" />
                <span>Найти друга или плейлист по коду</span>
              </h3>
              <p className="text-xs text-white/50 mt-0.5">
                Введите код профиля друга (<span className="font-mono-num text-white/75">IZN-...</span>) или
                код плейлиста (<span className="font-mono-num text-white/75">IZP-...</span>)
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleLookupCode();
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={friendCodeInput}
                onChange={(e) => setFriendCodeInput(e.target.value)}
                placeholder="Например IZN-7K4M-9X2P или IZP-4R8N-2V7Q"
                className="flex-1 iz-glass-input rounded-full px-4 py-2.5 text-xs sm:text-sm text-white placeholder:text-white/35 focus:outline-none font-mono-num"
              />
              <button
                type="submit"
                disabled={lookupBusy || !friendCodeInput.trim()}
                className="px-5 py-2.5 rounded-full bg-white text-slate-950 text-xs font-semibold flex items-center gap-1.5 hover:bg-white/90 transition cursor-pointer disabled:opacity-40"
              >
                {lookupBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                <span>Открыть</span>
              </button>
            </form>

            {lookupResult && renderLookupCard(lookupResult)}
          </div>

          {/* Saved Friends Grid */}
          <div className="iz-card-glass rounded-3xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">
                Мои друзья ({vault.friends.length})
              </h3>
              <button
                onClick={handleShareMyProfile}
                className="text-xs text-emerald-300 hover:text-emerald-200 flex items-center gap-1 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Мой код: {vault.profile.shareCode}</span>
              </button>
            </div>

            {vault.friends.length === 0 ? (
              <div className="py-6 text-center text-xs text-white/45">
                Отправьте друзьям свой код <span className="font-mono-num text-emerald-300">{vault.profile.shareCode}</span> или
                введите их код выше — сохранённые друзья появятся здесь для быстрого доступа в один клик!
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {vault.friends.map((fr) => (
                  <div
                    key={fr.code}
                    className="p-4 rounded-2xl bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.07] flex items-center justify-between gap-3 transition"
                  >
                    <button
                      onClick={() => handleLookupCode(fr.code)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <UserAvatar
                        avatarUrl={fr.avatarUrl}
                        name={fr.displayName}
                        sizeClass="w-11 h-11"
                        textClass="text-sm"
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {fr.displayName}
                        </div>
                        <div className="text-[11px] text-white/45 truncate">
                          @{fr.username} • {formatListenDuration(fr.totalListenSeconds)}
                        </div>
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => handleLookupCode(fr.code)}
                        className="px-3 py-1.5 rounded-full bg-white text-slate-950 text-[11px] font-semibold cursor-pointer"
                      >
                        Профиль
                      </button>
                      <button
                        onClick={() => onRemoveFriend(fr.code)}
                        title="Убрать из друзей"
                        className="p-1.5 rounded-full text-white/35 hover:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Share Individual Playlists */}
          <div className="iz-card-glass rounded-3xl p-5 sm:p-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Поделиться своими плейлистами</h3>
              <p className="text-xs text-white/45 mt-0.5">
                Создайте код IZP-... для любого плейлиста — друг сможет слушать его и добавить себе в один клик
              </p>
            </div>

            {playlists.length === 0 ? (
              <div className="text-xs text-white/40 py-4">У вас пока нет созданных плейлистов</div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {playlists.map((pl) => (
                  <div
                    key={pl.id}
                    className="p-3 rounded-2xl bg-white/[0.035] border border-white/[0.06] flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {pl.cover ? (
                        <img
                          src={normalizeArtworkUrl(pl.cover)}
                          alt=""
                          className="w-10 h-10 rounded-xl object-cover shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                          <FolderHeart className="w-4 h-4 text-white/40" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white truncate">{pl.name}</div>
                        <div className="text-[10px] text-white/40">{pl.tracks.length} треков</div>
                      </div>
                    </div>

                    <button
                      onClick={() => handleSharePlaylistCode(pl)}
                      disabled={sharingPlId === pl.id}
                      className="px-3 py-1.5 rounded-full iz-glass-pill hover:bg-white/12 text-[11px] font-medium text-emerald-200 flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {sharingPlId === pl.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : copiedKey === `pl-${pl.id}` ? (
                        <Check className="w-3 h-3 text-emerald-300" />
                      ) : (
                        <Share2 className="w-3 h-3" />
                      )}
                      <span>Код IZP</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: CROSS-DEVICE SYNC & BACKUP ==================== */}
      {subTab === 'devices' && (
        <div className="space-y-5">
          <div className="iz-card-glass rounded-3xl p-5 sm:p-6 space-y-4">
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-300" />
              <span>Как синхронизировать Windows (.exe) и Android (.apk)</span>
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="p-4 rounded-2xl bg-white/[0.035] border border-white/[0.06] space-y-1">
                <div className="text-emerald-300 font-semibold">1. Откройте второе устройство</div>
                <p className="text-white/55">
                  Установите IZNOFY на телефон или ПК и откройте вкладку «Аккаунт».
                </p>
              </div>
              <div className="p-4 rounded-2xl bg-white/[0.035] border border-white/[0.06] space-y-1">
                <div className="text-emerald-300 font-semibold">
                  2. Введите @{vault.profile.username}
                </div>
                <p className="text-white/55">
                  Войдите со своим паролем — облачный сейф расшифруется прямо на устройстве без VPN.
                </p>
              </div>
              <div className="p-4 rounded-2xl bg-white/[0.035] border border-white/[0.06] space-y-1">
                <div className="text-emerald-300 font-semibold">3. Живое слияние данных</div>
                <p className="text-white/55">
                  Новые лайки, плейлисты и часы прослушивания объединяются автоматически без потерь.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                onClick={handleExportAccountBackup}
                className="px-4 py-2 rounded-full iz-glass-pill hover:bg-white/12 text-xs text-white/85 flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-emerald-300" />
                <span>Скачать резервную копию профиля (.json)</span>
              </button>
            </div>
          </div>

          {savedSessions.length > 1 && (
            <div className="iz-card-glass rounded-3xl p-5 space-y-3">
              <h4 className="text-sm font-semibold text-white">
                Быстрое переключение аккаунтов на этом устройстве
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {savedSessions.map((s) => {
                  const isCurrent = s.username === session.username;
                  return (
                    <div
                      key={s.username}
                      className={`p-3 rounded-2xl border flex items-center justify-between gap-2 ${
                        isCurrent
                          ? 'bg-emerald-400/10 border-emerald-300/30'
                          : 'bg-white/[0.03] border-white/[0.06]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar
                          avatarUrl={s.avatarUrl}
                          name={s.displayName}
                          sizeClass="w-9 h-9"
                          textClass="text-xs"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">
                            {s.displayName}
                          </div>
                          <div className="text-[10px] text-white/45 truncate">@{s.username}</div>
                        </div>
                      </div>
                      {isCurrent ? (
                        <span className="text-[11px] text-emerald-300 font-medium px-2.5">
                          Активен
                        </span>
                      ) : (
                        <button
                          onClick={() => onSwitchSession(s)}
                          className="px-3 py-1.5 rounded-full bg-white text-slate-950 text-[11px] font-semibold cursor-pointer"
                        >
                          Переключить
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
