import React from 'react';
import { AudioSource, OriginPlatform, PLATFORM_META, SOURCE_META } from '../types';

export const YTMusicIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className}>
    <circle cx="12" cy="12" r="10" fill="#FF0033" />
    <circle cx="12" cy="12" r="6" stroke="white" strokeWidth="1.3" strokeOpacity="0.9" />
    <path d="M10.2 9.2L15 12L10.2 14.8V9.2Z" fill="white" />
  </svg>
);

export const SoundCloudIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className}>
    <rect width="24" height="24" rx="6" fill="#FF5500" />
    <path
      d="M11.5 8.5C13.8 8.5 15.6 10.2 15.9 12.4C16.2 12.2 16.6 12.1 17.1 12.1C18.5 12.1 19.6 13.2 19.6 14.6C19.6 16 18.5 17 17.1 17H11.2C10.8 17 10.5 16.7 10.5 16.3V9.5C10.5 8.9 10.9 8.5 11.5 8.5Z"
      fill="white"
    />
    <path d="M8.5 10.5V17M6.5 12V17M4.7 13.5V16.5" stroke="white" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const AudiusIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className}>
    <defs>
      <linearGradient id="audGrad" x1="0" y1="0" x2="24" y2="24">
        <stop offset="0%" stopColor="#CC0FE0" />
        <stop offset="100%" stopColor="#7E1BCC" />
      </linearGradient>
    </defs>
    <circle cx="12" cy="12" r="10" fill="url(#audGrad)" />
    <path d="M12 6.2L17.6 16.2H14.3L12 12.1L9.7 16.2H6.4L12 6.2Z" fill="white" />
  </svg>
);

export const LocalDeviceIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className}>
    <defs>
      <linearGradient id="locGrad" x1="0" y1="0" x2="24" y2="24">
        <stop offset="0%" stopColor="#34D399" />
        <stop offset="100%" stopColor="#0EA5E9" />
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="20" height="20" rx="6" fill="url(#locGrad)" />
    <path
      d="M7 14.5V10.5M10.3 16.5V7.5M13.7 15V9.5M17 13.5V11"
      stroke="#041014"
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
);

export const SpotifyIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className}>
    <circle cx="12" cy="12" r="10" fill="#1ED760" />
    <path
      d="M7.2 10.1C10.4 9.1 14.3 9.3 17.1 10.9M7.9 13.1C10.5 12.3 13.7 12.5 16 13.9M8.5 15.9C10.6 15.3 13.2 15.4 15.1 16.5"
      stroke="#070A0D"
      strokeWidth="1.75"
      strokeLinecap="round"
    />
  </svg>
);

export const YandexMusicIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className}>
    <circle cx="12" cy="12" r="10" fill="#FFCC00" />
    <path
      d="M12 4.8L13.6 9.6L18.5 8.2L15.1 12L18.5 15.8L13.6 14.4L12 19.2L10.4 14.4L5.5 15.8L8.9 12L5.5 8.2L10.4 9.6L12 4.8Z"
      fill="#0B0F14"
    />
  </svg>
);

export const SourceIcon: React.FC<{ source: AudioSource; className?: string }> = ({ source, className }) => {
  if (source === 'ytmusic') return <YTMusicIcon className={className} />;
  if (source === 'soundcloud') return <SoundCloudIcon className={className} />;
  if (source === 'local') return <LocalDeviceIcon className={className} />;
  return <AudiusIcon className={className} />;
};

export const PlatformIcon: React.FC<{ platform: OriginPlatform; className?: string }> = ({ platform, className }) => {
  if (platform === 'spotify') return <SpotifyIcon className={className} />;
  if (platform === 'yandex') return <YandexMusicIcon className={className} />;
  if (platform === 'ytmusic') return <YTMusicIcon className={className} />;
  return <img src="/favicon.png" alt="IZNOFY" className={`${className || 'w-4 h-4'} rounded`} />;
};

export const SourceBadge: React.FC<{ source: AudioSource; compact?: boolean }> = ({ source, compact }) => {
  const meta = SOURCE_META[source] || SOURCE_META.ytmusic;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium border backdrop-blur-md ${meta.badgeClass}`}
      title={`${meta.label} (${meta.roleHint})`}
    >
      <SourceIcon source={source} className="w-3 h-3 shrink-0 opacity-85" />
      <span>{compact ? meta.shortLabel : meta.label}</span>
    </span>
  );
};

export const PlatformBadge: React.FC<{ platform: OriginPlatform }> = ({ platform }) => {
  const meta = PLATFORM_META[platform];
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border backdrop-blur-md ${meta.badgeClass}`}>
      <PlatformIcon platform={platform} className="w-3 h-3 shrink-0 opacity-90" />
      <span>{meta.label}</span>
    </span>
  );
};
