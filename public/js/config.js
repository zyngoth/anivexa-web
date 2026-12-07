// Shared, dependency-free constants for Anivexa Web.

export const API_BASE = '/api';

export const PROVIDERS = [
  'anihq',
  'reanime',
  'anikoto',
  'animegg',
  'animenosub',
  'anizone',
  'aniwaves',
  'pahenime',
  'kaa',
  'animedunya',
  'animeonsen',
  'anipm',
  'animeheaven',
  'mmani',
];

export const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery',
  'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
  'Mecha', 'Psychological', 'Historical', 'Music', 'School',
  'Shounen', 'Shoujo', 'Seinen', 'Josei',
];

export const FORMATS = [
  ['TV', 'TV'], ['TV_SHORT', 'TV Short'], ['MOVIE', 'Movie'], ['SPECIAL', 'Special'],
  ['OVA', 'OVA'], ['ONA', 'ONA'], ['MUSIC', 'Music'],
];

export const PROVIDER_LABELS = {
  anihq: 'AniHQ',
  reanime: 'Reanime',
  anikoto: 'AniKoto',
  animegg: 'AnimeGG',
  animenosub: 'AnimeNoSub',
  anizone: 'AniZone',
  aniwaves: 'AniWaves',
  pahenime: 'PaheAnime',
  kaa: 'KickAssAnime',
  animedunya: 'AnimeDunya',
  animeonsen: 'AnimeOnSen',
  anipm: 'AniPM',
  animeheaven: 'AnimeHeaven',
  mmani: 'Mmani',
};

export const SETTINGS_DEFAULTS = {
  theme: 'dark',
  defaultAudio: 'sub',
  preferredProviders: ['anihq', 'anizone', 'pahenime'],
  hideMature: true,
  adultMode: false,
  adultModePreviousHideMature: true,
  calendarPersonal: true,
  allowProxyDecoded: false,
  autoFailover: true,
  subtitleLanguage: 'en',
  autoplay: true,
  quality: 'auto',
  debugTelemetry: false,
};

export const STATUS = {
  READY: 'ready',
  PARTIAL: 'partial',
  PROXY: 'proxy',
  EMPTY: 'empty',
  NOMATCH: 'nomatch',
};

// Single persisted state key. Exported for diagnostics/tests; store.js owns the shape.
export const STORAGE_KEY = 'anivexa-web:v1';
