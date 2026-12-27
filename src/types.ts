export type GlowMode = "musicSync" | "ambient" | "cyclic" | "breathe" | "static";
export type GradientType = "twoColor" | "oneColor";
export type CoverStyle = "original" | "halftone" | "matrix" | "poster" | "crossweave";

export interface CustomPreset {
  id: string;
  name: string;
  primaryColor: string;
  secondaryColor: string;
  gradientType: GradientType;
}

export interface EdgeFlags {
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
}

export interface AppSettings {
  schemaVersion: number;
  enabled: boolean;
  autoAlbumColors: boolean;
  pauseOnFullscreen: boolean;
  keepScreenAwake: boolean;
  taskbarInset: boolean;
  edges: EdgeFlags;
  monitorMultipliers: Record<string, number>;
  customPresets: CustomPreset[];
  lyricsOffsetMs: number;
  seenWelcome: boolean;
  mode: GlowMode;
  gradientType: GradientType;
  primaryColor: string;
  secondaryColor: string;
  thickness: number;
  glow: number;
  opacity: number;
  speed: number;
  cornerRadius: number;
  disabledMonitors: string[];
}

export interface MediaInfo {
  hasSession: boolean;
  title: string;
  artist: string;
  album: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  updatedAtMs: number;
  coverDataUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
}

export interface PlaybackTick {
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  updatedAtMs: number;
}

export interface LyricWord {
  timeMs: number;
  text: string;
}

export interface LyricLine {
  timeMs: number;
  text: string;
  words?: LyricWord[];
}

export interface LyricsResult {
  synced: LyricLine[];
  plain: string | null;
}

export interface AudioBeat {
  energy: number;
  bass: number;
  mid: number;
  high: number;
  pulse: number;
}

export interface MonitorInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  workX: number;
  workY: number;
  workWidth: number;
  workHeight: number;
  scaleFactor: number;
  isPrimary: boolean;
  enabled: boolean;
}

export interface ColorPreset {
  id: string;
  name: string;
  primaryColor: string;
  secondaryColor: string;
  gradientType: GradientType;
}

export const COLOR_PRESETS: ColorPreset[] = [
  {
    id: "sweater-weather",
    name: "Warm Vinyl",
    primaryColor: "#f5e1b8",
    secondaryColor: "#d98254",
    gradientType: "twoColor",
  },
  {
    id: "rose-pulse",
    name: "Rose Pulse",
    primaryColor: "#f45b7a",
    secondaryColor: "#7c3aed",
    gradientType: "twoColor",
  },
  {
    id: "midnight-aurora",
    name: "Aurora",
    primaryColor: "#38bdf8",
    secondaryColor: "#34d399",
    gradientType: "twoColor",
  },
  {
    id: "cyber-neon",
    name: "Cyber Neon",
    primaryColor: "#00f0ff",
    secondaryColor: "#ff2a85",
    gradientType: "twoColor",
  },
  {
    id: "reze-violet",
    name: "Velvet Crimson",
    primaryColor: "#e11d48",
    secondaryColor: "#9333ea",
    gradientType: "twoColor",
  },
  {
    id: "pure-halo",
    name: "Pure Halo",
    primaryColor: "#ffffff",
    secondaryColor: "#cbd5e1",
    gradientType: "oneColor",
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  schemaVersion: 1,
  enabled: true,
  autoAlbumColors: true,
  pauseOnFullscreen: false,
  keepScreenAwake: false,
  taskbarInset: false,
  edges: { top: true, right: true, bottom: true, left: true },
  monitorMultipliers: {},
  customPresets: [],
  lyricsOffsetMs: 0,
  seenWelcome: false,
  mode: "musicSync",
  gradientType: "twoColor",
  primaryColor: "#f5e1b8",
  secondaryColor: "#d98254",
  thickness: 16,
  glow: 0.72,
  opacity: 0.92,
  speed: 1.0,
  cornerRadius: 16,
  disabledMonitors: [],
};

export const DEFAULT_MEDIA: MediaInfo = {
  hasSession: false,
  title: "",
  artist: "",
  album: "",
  isPlaying: false,
  positionMs: 0,
  durationMs: 0,
  updatedAtMs: 0,
  coverDataUrl: null,
  primaryColor: "#f5e1b8",
  secondaryColor: "#d98254",
};
