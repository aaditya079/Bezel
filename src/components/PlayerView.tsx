import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppSettings,
  AudioBeat,
  CoverStyle,
  DEFAULT_MEDIA,
  DEFAULT_SETTINGS,
  LyricLine,
  LyricsResult,
  MediaInfo,
  PlaybackTick,
} from "../types";
import { StyledCoverCanvas } from "./StyledCoverCanvas";
import {
  IconArt,
  IconClose,
  IconFullscreen,
  IconMinimize,
  IconMinus,
  IconMore,
  IconNext,
  IconPause,
  IconPlay,
  IconPlus,
  IconPrev,
  IconSparkles,
} from "./Icons";

const COVER_STYLES: { id: CoverStyle; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "halftone", label: "Halftone" },
  { id: "matrix", label: "Matrix" },
  { id: "poster", label: "Poster" },
  { id: "crossweave", label: "Crossweave" },
];

type LyricDisplayMode = "constellation" | "classic" | "typewriter" | "subtitle";
type FontChoice = "sans" | "serif" | "mono";

const FUNCTION_WORDS = new Set([
  "a", "an", "the", "i", "to", "of", "in", "on", "at", "by", "for", "is", "it",
  "be", "as", "my", "we", "me", "or", "and", "but", "so", "if", "do", "no", "up",
]);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

interface BgStar {
  x: number;
  y: number;
  size: number;
  delay: number;
  duration: number;
}

const BG_STARS: BgStar[] = Array.from({ length: 28 }, (_, i) => {
  const rng = mulberry32(1009 + i * 97);
  return {
    x: 4 + rng() * 92,
    y: 6 + rng() * 88,
    size: 1.5 + rng() * 1.7,
    delay: rng() * 4,
    duration: 2.5 + rng() * 3.0,
  };
});

interface DustMote {
  x: number;
  y: number;
  size: number;
  delay: number;
  duration: number;
}

const DUST_MOTES: DustMote[] = Array.from({ length: 14 }, (_, i) => {
  const rng = mulberry32(4099 + i * 131);
  return {
    x: 6 + rng() * 88,
    y: 8 + rng() * 84,
    size: 2 + rng() * 2.5,
    delay: rng() * 6,
    duration: 9 + rng() * 8,
  };
});

function FourPointStar({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 1.5 L14.4 9.6 L22.5 12 L14.4 14.4 L12 22.5 L9.6 14.4 L1.5 12 L9.6 9.6 Z"
        fill="currentColor"
      />
    </svg>
  );
}

interface StarNode {
  word: string;
  x: number;
  y: number;
  size: number;
  wEst: number;
}

const SKY_ZONES = [
  { xMin: 8, xMax: 88, yMin: 14, yMax: 72 },
  { xMin: 12, xMax: 92, yMin: 18, yMax: 80 },
  { xMin: 9, xMax: 91, yMin: 15, yMax: 82 },
  { xMin: 10, xMax: 90, yMin: 16, yMax: 78 },
];

function buildConstellationNodes(
  line: LyricLine,
  lineIdx: number
): StarNode[] {
  const words = line.text.split(/\s+/).filter(Boolean);
  const n = words.length;
  if (n === 0) return [];

  const zone = SKY_ZONES[Math.abs(lineIdx) % SKY_ZONES.length];
  const lineSeed = lineIdx * 97 + 13;
  const rng = mulberry32(lineSeed + line.timeMs);
  const pattern = Math.floor(rng() * 4);
  const dirY = rng() > 0.5 ? 1 : -1;
  const phase = rng() * Math.PI * 2;
  const twoRows = n > 7;
  const placed: StarNode[] = [];

  const zoneW = zone.xMax - zone.xMin;
  const zoneH = zone.yMax - zone.yMin;
  const zoneMidY = (zone.yMin + zone.yMax) * 0.5;

  for (let i = 0; i < n; i++) {
    const word = words[i];
    const clean = word.toLowerCase().replace(/[^a-z0-9]/g, "");
    const hasPunct = /[.,!?…]$/.test(word);
    const isFunc = FUNCTION_WORDS.has(clean) && !hasPunct;

    let size = 1.05;
    if (isFunc) {
      size = 0.72;
    } else if (word.length >= 6 || hasPunct || i === n - 1) {
      size = 1.6 + rng() * 0.5;
    } else {
      size = 1.05 + rng() * 0.22;
    }
    if (twoRows) size *= 0.88;

    const wEst = Math.max(6, word.length * 1.45 * size + 4);
    const minX = Math.max(8, wEst * 0.55 + 2);
    const maxX = Math.min(92, 95 - wEst * 0.55);

    let cx = zone.xMin + zoneW * 0.5;
    let cy = zoneMidY;

    if (twoRows) {
      const half = Math.ceil(n / 2);
      const row = i < half ? 0 : 1;
      const rowIdx = row === 0 ? i : i - half;
      const rowLen = row === 0 ? half : n - half;
      const t = rowLen <= 1 ? 0.5 : rowIdx / (rowLen - 1);
      cx = zone.xMin + t * zoneW + (rng() - 0.5) * 2.5;
      const prevSameRow = rowIdx > 0 ? placed[placed.length - 1] : null;
      if (prevSameRow) {
        cx = Math.max(cx, prevSameRow.x + Math.max(5.5, (prevSameRow.wEst + wEst) * 0.34));
      }
      const zig = (rowIdx % 2 === 0 ? -1 : 1) * 4.5 * dirY;
      const wave = Math.sin(t * Math.PI * 1.5 + phase) * (zoneH * 0.14) * dirY;
      cy = (row === 0 ? zone.yMin + zoneH * 0.24 : zone.yMin + zoneH * 0.76) + wave + zig;
    } else {
      const t = n === 1 ? 0.5 : i / (n - 1);
      cx = zone.xMin + t * zoneW + (rng() - 0.5) * 3;
      const prev = placed.length > 0 ? placed[placed.length - 1] : null;
      if (prev) {
        cx = Math.max(cx, prev.x + Math.max(6, (prev.wEst + wEst) * 0.36));
      }

      if (pattern === 0) {
        const arc = 4 * t * (1 - t);
        cy = zoneMidY + (arc - 0.5) * (zoneH * 0.72) * dirY + (i % 2 === 0 ? -4 : 4);
      } else if (pattern === 1) {
        cy = zoneMidY + (i % 2 === 0 ? -1 : 1) * (zoneH * 0.36) * dirY + (t - 0.5) * 8;
      } else if (pattern === 2) {
        cy = zoneMidY + Math.sin(t * Math.PI * 2.0 + phase) * (zoneH * 0.42) * dirY;
      } else {
        cy = zoneMidY + (t - 0.5) * (zoneH * 0.76) * dirY + (i % 2 === 0 ? -4 : 4);
      }
    }

    cx = Math.max(minX, Math.min(maxX, cx));
    cy = Math.max(14, Math.min(82, cy));

    const prevPlaced = placed.length > 0 ? placed[placed.length - 1] : null;
    if (prevPlaced && Math.abs(cy - prevPlaced.y) < 8) {
      const pushUp = prevPlaced.y > zoneMidY;
      cy = pushUp
        ? Math.max(14, prevPlaced.y - (9 + rng() * 4))
        : Math.min(82, prevPlaced.y + (9 + rng() * 4));
    }

    placed.push({ word, x: cx, y: cy, size, wEst });
  }

  return placed;
}

type ExpandedTab = "lyrics" | "artwork";

export function PlayerView() {
  const [media, setMedia] = useState<MediaInfo>(DEFAULT_MEDIA);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [plainLyrics, setPlainLyrics] = useState<string | null>(null);
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<ExpandedTab>("lyrics");
  const [coverStyle, setCoverStyle] = useState<CoverStyle>("halftone");
  const [lyricMode, setLyricMode] = useState<LyricDisplayMode>("constellation");
  const [fontFamily, setFontFamily] = useState<FontChoice>("sans");
  const [textScale, setTextScale] = useState(1.0);
  const [highContrast, setHighContrast] = useState(false);
  const [lyricsBgArt, setLyricsBgArt] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("bezel.lyricsBgArt");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [constellation3d, setConstellation3d] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("bezel.constellation3d");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [beat, setBeat] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [ipcError, setIpcError] = useState<string | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const classicListRef = useRef<HTMLDivElement | null>(null);
  const lrcInputRef = useRef<HTMLInputElement | null>(null);
  const posRef = useRef(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!constellation3d || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
    const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2));
    stageRef.current.style.setProperty("--px", nx.toFixed(3));
    stageRef.current.style.setProperty("--py", ny.toFixed(3));
  };

  const handleStageMouseLeave = () => {
    if (!stageRef.current) return;
    stageRef.current.style.setProperty("--px", "0");
    stageRef.current.style.setProperty("--py", "0");
  };

  useEffect(() => {
    invoke<MediaInfo>("get_media_info").then(setMedia).catch((e) => setIpcError(String(e)));
    invoke<AppSettings>("get_settings").then(setSettings).catch((e) => setIpcError(String(e)));

    let unlistenMedia: (() => void) | undefined;
    let unlistenTick: (() => void) | undefined;
    let unlistenBeat: (() => void) | undefined;
    let unlistenSettings: (() => void) | undefined;

    listen<MediaInfo>("media-updated", (e) => setMedia(e.payload)).then((fn) => {
      unlistenMedia = fn;
    });
    listen<PlaybackTick>("playback-tick", (e) => {
      setMedia((prev) => ({ ...prev, ...e.payload }));
    }).then((fn) => {
      unlistenTick = fn;
    });
    listen<AudioBeat>("audio-beat", (e) => setBeat(e.payload.pulse)).then((fn) => {
      unlistenBeat = fn;
    });
    listen<AppSettings>("settings-updated", (e) => setSettings(e.payload)).then((fn) => {
      unlistenSettings = fn;
    });

    return () => {
      unlistenMedia?.();
      unlistenTick?.();
      unlistenBeat?.();
      unlistenSettings?.();
    };
  }, []);

  const fetchLyrics = (forceRefresh = false) => {
    if (!media.hasSession || !media.title) {
      setLyrics([]);
      setPlainLyrics(null);
      return;
    }
    setLoadingLyrics(true);
    invoke<LyricsResult>("get_synced_lyrics", {
      title: media.title,
      artist: media.artist,
      album: media.album,
      durationMs: media.durationMs,
      forceRefresh,
    })
      .then((res) => {
        setLyrics(res.synced || []);
        setPlainLyrics(res.plain || null);
        setLoadingLyrics(false);
      })
      .catch((e) => {
        setLyrics([]);
        setPlainLyrics(null);
        setLoadingLyrics(false);
        setIpcError(String(e));
      });
  };

  useEffect(() => {
    fetchLyrics(false);
  }, [media.hasSession, media.title, media.artist, media.album]);

  useEffect(() => {
    if (!media.hasSession || media.coverDataUrl) return;
    const id = window.setTimeout(() => {
      invoke<MediaInfo>("get_media_info")
        .then((fresh) => {
          if (fresh.hasSession && fresh.coverDataUrl) {
            setMedia(fresh);
          }
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearTimeout(id);
  }, [media.hasSession, media.coverDataUrl, media.title, media.artist]);

  useEffect(() => {
    if (!media.isPlaying) return;
    const intervalMs = expanded && tab === "lyrics" ? 90 : 250;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [media.isPlaying, expanded, tab]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        menuBtnRef.current &&
        !menuBtnRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!expanded || menuOpen) {
      setChromeVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      return;
    }
    const scheduleHide = () => {
      setChromeVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        setChromeVisible(false);
      }, 2000);
    };
    scheduleHide();
    const onMove = (e: MouseEvent) => {
      const overChrome = e.clientY < 68 || e.clientY > window.innerHeight - 96;
      if (overChrome) {
        setChromeVisible(true);
        if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      } else {
        scheduleHide();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === "Escape" && isFullscreen) {
        setIsFullscreen(false);
        invoke("toggle_player_fullscreen", { fullscreen: false }).catch(() => {});
      } else if (e.key === " ") {
        e.preventDefault();
        invoke("media_transport", { action: "play_pause" }).catch(() => {});
      } else if (e.key === "ArrowLeft") {
        seekTo(posRef.current - 5000);
      } else if (e.key === "ArrowRight") {
        seekTo(posRef.current + 5000);
      } else if (e.key.toLowerCase() === "l") {
        openExpanded("lyrics");
      } else if (e.key.toLowerCase() === "a") {
        openExpanded("artwork");
      } else if (e.key.toLowerCase() === "f" && expanded) {
        toggleFullscreen();
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("keydown", onKey);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [expanded, isFullscreen, menuOpen]);

  const livePosMs = useMemo(() => {
    if (!media.hasSession) return 0;
    const delta = media.isPlaying && media.updatedAtMs > 0 ? Math.max(0, nowMs - media.updatedAtMs) : 0;
    const est = media.positionMs + delta;
    return media.durationMs > 0 ? Math.min(est, media.durationMs) : est;
  }, [media, nowMs]);

  const currentPosMs = draggingMs !== null ? draggingMs : livePosMs;
  posRef.current = currentPosMs;
  const lyricClockMs = Math.max(0, currentPosMs + (settings.lyricsOffsetMs || 0));

  const openExpanded = (targetTab: ExpandedTab) => {
    setMenuOpen(false);
    if (expanded && tab === targetTab) {
      if (isFullscreen) {
        setIsFullscreen(false);
        invoke("toggle_player_fullscreen", { fullscreen: false }).catch(() => {});
      }
      setExpanded(false);
      invoke("set_player_lyrics_mode", { expanded: false }).catch(() => {});
    } else {
      setTab(targetTab);
      if (!expanded) {
        setExpanded(true);
        invoke("set_player_lyrics_mode", { expanded: true }).catch(() => {});
      }
    }
  };

  const toggleFullscreen = () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    invoke("toggle_player_fullscreen", { fullscreen: next }).catch(() => {});
  };

  const hidePlayer = () => {
    setMenuOpen(false);
    if (isFullscreen) {
      setIsFullscreen(false);
      invoke("toggle_player_fullscreen", { fullscreen: false }).catch(() => {});
    }
    getCurrentWindow().hide().catch(() => {});
    invoke("notify_player_hidden").catch(() => {});
  };

  const minimizePlayer = () => {
    getCurrentWindow().minimize().catch(() => {});
  };

  const sendAction = (action: "play_pause" | "next" | "previous") => {
    invoke("media_transport", { action }).catch((e) => setIpcError(String(e)));
  };

  const seekTo = (ms: number) => {
    const clamped = Math.max(0, media.durationMs > 0 ? Math.min(media.durationMs, ms) : ms);
    setMedia((prev) => ({
      ...prev,
      positionMs: Math.round(clamped),
      updatedAtMs: Date.now(),
    }));
    setNowMs(Date.now());
    invoke("media_seek", { positionMs: Math.round(clamped) }).catch(() => {});
  };

  const commitDrag = () => {
    if (draggingMs !== null) {
      const target = draggingMs;
      setDraggingMs(null);
      seekTo(target);
    }
  };

  const handleImportLrc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const raw = await file.text();
    invoke<LyricLine[]>("parse_lrc_file", { raw })
      .then((lines) => {
        if (lines.length > 0) {
          setLyrics(lines);
          setPlainLyrics(null);
        } else {
          setPlainLyrics(raw);
        }
      })
      .catch((err) => setIpcError(String(err)));
    e.target.value = "";
  };

  const updateSettingFlag = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    const updated = { ...settings, [key]: value };
    setSettings(updated);
    invoke("update_settings", { newSettings: updated }).catch((e) => setIpcError(String(e)));
  };

  const nudgeLyricsOffset = (deltaMs: number) => {
    const next = Math.max(-3000, Math.min(3000, (settings.lyricsOffsetMs || 0) + deltaMs));
    updateSettingFlag("lyricsOffsetMs", next);
  };

  const activeIdx = useMemo(() => {
    if (lyrics.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].timeMs <= lyricClockMs) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyrics, lyricClockMs]);

  useEffect(() => {
    if (lyricMode !== "classic" || activeIdx < 0 || !classicListRef.current) return;
    const el = classicListRef.current.querySelector(`[data-line-idx="${activeIdx}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [activeIdx, lyricMode]);

  const rawActiveLine = activeIdx >= 0 ? lyrics[activeIdx] : null;
  const nextLine = activeIdx >= 0 && activeIdx + 1 < lyrics.length ? lyrics[activeIdx + 1] : null;

  const activeLine = useMemo(() => {
    if (!rawActiveLine || !rawActiveLine.text.trim()) return null;
    const wordsCount = rawActiveLine.text.trim().split(/\s+/).length;
    if (!nextLine) {
      const maxDuration = Math.min(6000, Math.max(2800, wordsCount * 560));
      if (lyricClockMs > rawActiveLine.timeMs + maxDuration) {
        return null;
      }
    } else if (nextLine.timeMs - rawActiveLine.timeMs > 12000) {
      if (lyricClockMs > rawActiveLine.timeMs + 8000) {
        return null;
      }
    }
    return rawActiveLine;
  }, [rawActiveLine, nextLine, lyricClockMs]);

  const lingeringLayers = useMemo(() => {
    const layers: { lineIdx: number; nodes: StarNode[]; opacity: number }[] = [];
    if (activeIdx <= 0) return layers;
    const idx = activeIdx - 1;
    const ln = lyrics[idx];
    if (!ln || !ln.text.trim()) return layers;
    const nextLn = lyrics[idx + 1];
    if (nextLn && nextLn.timeMs - ln.timeMs > 6000) return layers;
    if (lyricClockMs - ln.timeMs >= 1400) return layers;
    layers.push({
      lineIdx: idx,
      nodes: buildConstellationNodes(ln, idx),
      opacity: 0.24,
    });
    return layers;
  }, [lyrics, activeIdx, lyricClockMs]);

  const starNodes: StarNode[] = useMemo(() => {
    if (!activeLine) return [];
    return buildConstellationNodes(activeLine, activeIdx);
  }, [activeLine, activeIdx]);

  const lineProgress = useMemo(() => {
    if (!activeLine) return 0;
    const wordsCount = activeLine.text.trim().split(/\s+/).filter(Boolean).length;
    const span = nextLine
      ? Math.max(800, Math.min(7000, (nextLine.timeMs - activeLine.timeMs) * 0.9))
      : Math.min(7000, Math.max(2400, wordsCount * 560));
    return Math.max(0, Math.min(1, (lyricClockMs - activeLine.timeMs) / span));
  }, [activeLine, nextLine, lyricClockMs]);

  const wordFloatIdx = useMemo(() => {
    if (!activeLine || starNodes.length === 0) return 0;
    const n = starNodes.length;
    if (n === 1) return 0;

    if (activeLine.words && activeLine.words.length >= n) {
      for (let i = 0; i < n - 1; i++) {
        const curT = activeLine.words[i].timeMs;
        const nextT = activeLine.words[i + 1].timeMs;
        if (lyricClockMs < curT) return Math.max(0, i - 0.15);
        if (lyricClockMs <= nextT) {
          const segSpan = Math.max(60, nextT - curT);
          return i + Math.max(0, Math.min(1, (lyricClockMs - curT) / segSpan));
        }
      }
      return n - 1;
    }

    const weights = starNodes.map((node) => {
      const cleanLen = node.word.replace(/[^a-zA-Z0-9]/g, "").length;
      return Math.max(2, cleanLen * 0.85 + 1.5);
    });
    const totalW = weights.reduce((acc, w) => acc + w, 0);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const startF = acc / totalW;
      acc += weights[i];
      const endF = acc / totalW;
      if (lineProgress <= endF || i === n - 1) {
        const local = Math.max(0, Math.min(1, (lineProgress - startF) / Math.max(0.01, endF - startF)));
        return Math.min(n - 1, i + local);
      }
    }
    return n - 1;
  }, [activeLine, starNodes, lyricClockMs, lineProgress]);

  const constellationFocus = useMemo(() => {
    if (!constellation3d || lyricMode !== "constellation" || starNodes.length === 0) {
      return { cx: 0, cy: 0 };
    }
    const i0 = Math.min(starNodes.length - 1, Math.max(0, Math.floor(wordFloatIdx)));
    const i1 = Math.min(starNodes.length - 1, i0 + 1);
    const t = Math.max(0, Math.min(1, wordFloatIdx - i0));
    const n0 = starNodes[i0];
    const n1 = starNodes[i1];
    const fx = n0.x + (n1.x - n0.x) * t;
    const fy = n0.y + (n1.y - n0.y) * t;
    const cx = Math.max(-1, Math.min(1, (fx - 50) / 36));
    const cy = Math.max(-1, Math.min(1, (fy - 50) / 30));
    return { cx, cy };
  }, [constellation3d, lyricMode, starNodes, wordFloatIdx]);

  const hasDuration = media.durationMs > 0;
  const progressPct = hasDuration ? Math.min(100, (currentPosMs / media.durationMs) * 100) : 0;

  const fontStack =
    fontFamily === "serif"
      ? '"Georgia", "Times New Roman", serif'
      : fontFamily === "mono"
      ? '"Consolas", "JetBrains Mono", monospace'
      : '"Inter", "Segoe UI", sans-serif';

  const renderScrubber = () => (
    <input
      type="range"
      aria-label="Playback position"
      className={`mini-scrub ${!hasDuration ? "is-live" : ""}`}
      min={0}
      max={hasDuration ? media.durationMs : 100}
      value={hasDuration ? currentPosMs : 0}
      disabled={!hasDuration}
      onChange={(e) => setDraggingMs(Number(e.target.value))}
      onPointerUp={commitDrag}
      onKeyUp={commitDrag}
      style={{ "--pct": `${progressPct}%` } as React.CSSProperties}
      title={hasDuration ? "Seek" : "Live / Unknown duration"}
    />
  );

  return (
    <div
      className={`player-shell ${expanded ? "is-lyrics" : "is-mini"} ${isFullscreen ? "is-fullscreen" : ""} ${!chromeVisible && expanded ? "chrome-hidden" : ""} ${highContrast ? "high-contrast" : ""}`}
      style={
        {
          "--p-accent-1": media.primaryColor,
          "--p-accent-2": media.secondaryColor,
          "--beat": beat.toFixed(3),
          "--lyric-font": fontStack,
          "--lyric-scale": textScale,
        } as React.CSSProperties
      }
    >
      <input
        ref={lrcInputRef}
        type="file"
        accept=".lrc,.txt"
        style={{ display: "none" }}
        onChange={handleImportLrc}
      />

      <div className={`player-drag-bar ${!chromeVisible && expanded ? "is-hidden" : ""}`}>
        <span className="drag-hint" data-tauri-drag-region>
          {expanded ? `${media.title || "Bezel"} — ${media.artist || ""}` : "Bezel"}
        </span>
        <div className="player-win-actions">
          <button
            ref={menuBtnRef}
            type="button"
            className={`lyrics-pill ${menuOpen ? "active" : ""}`}
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Quick menu"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            title="Quick Menu"
          >
            <IconMore size={14} />
          </button>
          {expanded && (
            <>
              <button
                type="button"
                className={`lyrics-pill ${tab === "lyrics" ? "active" : ""}`}
                onClick={() => openExpanded("lyrics")}
                aria-label="Lyrics view"
                title="Lyrics (L)"
              >
                <IconSparkles size={13} />
                <span>Lyrics</span>
              </button>
              <button
                type="button"
                className={`lyrics-pill ${tab === "artwork" ? "active" : ""}`}
                onClick={() => openExpanded("artwork")}
                aria-label="Artwork view"
                title="Artwork (A)"
              >
                <IconArt size={13} />
                <span>Art</span>
              </button>
              <button
                type="button"
                className={`lyrics-pill ${isFullscreen ? "active" : ""}`}
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                title="Toggle Fullscreen (F / Esc)"
              >
                <IconFullscreen size={13} />
              </button>
            </>
          )}
          <button
            type="button"
            className="win-close-btn"
            onClick={minimizePlayer}
            aria-label="Minimize player"
            title="Minimize"
          >
            <IconMinimize size={13} />
          </button>
          <button
            type="button"
            className="win-close-btn"
            onClick={hidePlayer}
            aria-label="Hide player"
            title="Hide"
          >
            <IconClose size={13} />
          </button>
        </div>
      </div>

      {ipcError && (
        <div className="error-toast" role="alert">
          <span className="error-toast-msg">{ipcError}</span>
          <button
            type="button"
            className="error-toast-close"
            onClick={() => setIpcError(null)}
            aria-label="Dismiss error"
          >
            <IconClose size={12} />
          </button>
        </div>
      )}

      {menuOpen && (
        <div ref={menuRef} className="quick-menu-popover" role="menu" aria-label="Quick menu">
          <div className="qm-section">
            <span className="qm-label">Lyric Mode</span>
            <div className="qm-pills">
              {(["constellation", "classic", "typewriter", "subtitle"] as LyricDisplayMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={lyricMode === m ? "active" : ""}
                  onClick={() => setLyricMode(m)}
                >
                  {m[0].toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="qm-section">
            <span className="qm-label">Font</span>
            <div className="qm-pills">
              {(["sans", "serif", "mono"] as FontChoice[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={fontFamily === f ? "active" : ""}
                  onClick={() => setFontFamily(f)}
                >
                  {f[0].toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="qm-row">
            <span>Text Size</span>
            <div className="qm-slider-wrap">
              <input
                type="range"
                aria-label="Text size"
                min={0.75}
                max={1.45}
                step={0.05}
                value={textScale}
                onChange={(e) => setTextScale(parseFloat(e.target.value))}
              />
              <span className="slider-val">{Math.round(textScale * 100)}%</span>
            </div>
          </div>

          <label className="qm-toggle">
            <span>Auto Sync Colors</span>
            <span className="switch switch-sm">
              <input
                type="checkbox"
                aria-label="Auto sync colors"
                checked={settings.autoAlbumColors}
                onChange={(e) => updateSettingFlag("autoAlbumColors", e.target.checked)}
              />
              <span className="switch-track" />
            </span>
          </label>
          <label className="qm-toggle">
            <span>Keep Screen Awake</span>
            <span className="switch switch-sm">
              <input
                type="checkbox"
                aria-label="Keep screen awake"
                checked={settings.keepScreenAwake}
                onChange={(e) => updateSettingFlag("keepScreenAwake", e.target.checked)}
              />
              <span className="switch-track" />
            </span>
          </label>
          <label className="qm-toggle">
            <span>High Contrast</span>
            <span className="switch switch-sm">
              <input
                type="checkbox"
                aria-label="High contrast lyrics"
                checked={highContrast}
                onChange={(e) => setHighContrast(e.target.checked)}
              />
              <span className="switch-track" />
            </span>
          </label>
          <label className="qm-toggle">
            <span>Lyrics Background Art</span>
            <span className="switch switch-sm">
              <input
                type="checkbox"
                aria-label="Lyrics background art"
                checked={lyricsBgArt}
                onChange={(e) => {
                  const next = e.target.checked;
                  setLyricsBgArt(next);
                  try {
                    localStorage.setItem("bezel.lyricsBgArt", String(next));
                  } catch {
                    // ignore storage errors
                  }
                }}
              />
              <span className="switch-track" />
            </span>
          </label>
          <label className="qm-toggle">
            <span>3D Depth</span>
            <span className="switch switch-sm">
              <input
                type="checkbox"
                aria-label="3D depth"
                checked={constellation3d}
                onChange={(e) => {
                  const next = e.target.checked;
                  setConstellation3d(next);
                  try {
                    localStorage.setItem("bezel.constellation3d", String(next));
                  } catch {
                    // ignore storage errors
                  }
                }}
              />
              <span className="switch-track" />
            </span>
          </label>

          <div className="qm-pills">
            <button type="button" onClick={() => lrcInputRef.current?.click()}>
              Import .lrc
            </button>
            <button type="button" onClick={() => fetchLyrics(true)}>
              Retry Lyrics
            </button>
          </div>
        </div>
      )}

      {!expanded ? (
        <div className="mini-player-body">
          <button
            type="button"
            className="mini-cover mini-cover-btn"
            onClick={() => openExpanded("artwork")}
            title="Expand Cover Art"
          >
            <StyledCoverCanvas
              coverDataUrl={media.coverDataUrl}
              styleMode={coverStyle}
              primaryColor={media.primaryColor}
              secondaryColor={media.secondaryColor}
              title={media.title}
              artist={media.artist}
              beat={beat}
            />
          </button>
          <div className="mini-info">
            <div className="mini-title">{media.title || "Nothing Playing"}</div>
            <div className="mini-artist">{media.artist || "Start any music app"}</div>
            {renderScrubber()}
          </div>
          <div className="mini-right-col">
            <div className="transport-btns">
              <button type="button" onClick={() => sendAction("previous")} aria-label="Previous track" title="Previous">
                <IconPrev size={13} />
              </button>
              <button
                type="button"
                className="play-btn"
                onClick={() => sendAction("play_pause")}
                aria-label={media.isPlaying ? "Pause" : "Play"}
                title={media.isPlaying ? "Pause" : "Play"}
              >
                {media.isPlaying ? <IconPause size={13} /> : <IconPlay size={13} />}
              </button>
              <button type="button" onClick={() => sendAction("next")} aria-label="Next track" title="Next">
                <IconNext size={13} />
              </button>
            </div>
            <button
              type="button"
              className="mini-lyrics-pill"
              onClick={() => openExpanded("lyrics")}
              aria-label="Open lyrics"
              title="Lyrics (L)"
            >
              <IconSparkles size={12} />
              <span>Lyrics</span>
            </button>
          </div>
        </div>
      ) : tab === "artwork" ? (
        <div className={`artwork-stage ${isFullscreen ? "is-fullscreen-art" : ""}`}>
          {media.coverDataUrl && (
            <div
              className="artwork-ambient-bg"
              style={{ backgroundImage: `url(${media.coverDataUrl})` }}
            />
          )}
          <div className="artwork-vignette" />
          <div className={`artwork-frame ${media.isPlaying ? "is-playing" : ""}`}>
            <StyledCoverCanvas
              coverDataUrl={media.coverDataUrl}
              styleMode={coverStyle}
              primaryColor={media.primaryColor}
              secondaryColor={media.secondaryColor}
              title={media.title}
              artist={media.artist}
              beat={beat}
            />
          </div>
          <div className={`artwork-meta-bar ${!chromeVisible && isFullscreen ? "is-hidden" : ""}`}>
            <div className="artwork-track-info">
              <span className="artwork-title">{media.title || "Nothing Playing"}</span>
              <span className="artwork-artist">{media.artist || "Bezel"}</span>
            </div>
            <div className="style-picker-pill">
              {COVER_STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  className={coverStyle === st.id ? "active" : ""}
                  onClick={() => setCoverStyle(st.id)}
                >
                  {st.label}
                </button>
              ))}
            </div>
            <div className="expanded-controls">
              <span className="time-label">{formatTime(currentPosMs)}</span>
              {renderScrubber()}
              <span className="time-label">{hasDuration ? formatTime(media.durationMs) : "LIVE"}</span>
              <div className="transport-btns">
                <button type="button" onClick={() => sendAction("previous")} aria-label="Previous track" title="Previous">
                  <IconPrev size={13} />
                </button>
                <button type="button" onClick={() => seekTo(currentPosMs - 15000)} aria-label="Rewind 15 seconds" title="-15s">
                  -15
                </button>
                <button
                  type="button"
                  className="play-btn"
                  onClick={() => sendAction("play_pause")}
                  aria-label={media.isPlaying ? "Pause" : "Play"}
                  title={media.isPlaying ? "Pause" : "Play"}
                >
                  {media.isPlaying ? <IconPause size={13} /> : <IconPlay size={13} />}
                </button>
                <button type="button" onClick={() => seekTo(currentPosMs + 15000)} aria-label="Forward 15 seconds" title="+15s">
                  +15
                </button>
                <button type="button" onClick={() => sendAction("next")} aria-label="Next track" title="Next">
                  <IconNext size={13} />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div
          ref={stageRef}
          className={`constellation-stage ${lyricsBgArt && media.coverDataUrl ? "has-bg-art" : ""} ${constellation3d && lyricMode === "constellation" ? "is-3d" : ""} ${constellation3d && media.isPlaying ? "is-floating" : ""}`}
          style={
            {
              fontFamily: "var(--lyric-font)",
              "--cx": constellationFocus.cx.toFixed(3),
              "--cy": constellationFocus.cy.toFixed(3),
            } as React.CSSProperties
          }
          onMouseMove={handleStageMouseMove}
          onMouseLeave={handleStageMouseLeave}
        >
          {lyricsBgArt && media.coverDataUrl && (
            <>
              <div
                className="lyrics-art-bg"
                aria-hidden="true"
                style={{ backgroundImage: `url(${media.coverDataUrl})` }}
              />
              <div className="lyrics-art-scrim" aria-hidden="true" />
            </>
          )}
          {(lyricMode !== "constellation" || constellation3d) && (
            <>
              {lyricMode !== "constellation" && <div className="nebula-glow" aria-hidden="true" />}
              <div className={`bg-starfield ${lyricMode === "constellation" ? "is-subtle" : ""}`} aria-hidden="true">
                {BG_STARS.map((st, idx) => (
                  <span
                    key={idx}
                    className="bg-star"
                    style={{
                      left: `${st.x}%`,
                      top: `${st.y}%`,
                      width: `${st.size}px`,
                      height: `${st.size}px`,
                      animationDelay: `${st.delay}s`,
                      animationDuration: `${st.duration}s`,
                    }}
                  />
                ))}
              </div>
              <div className={`dust-motes ${lyricMode === "constellation" ? "is-subtle" : ""}`} aria-hidden="true">
                {DUST_MOTES.map((mote, idx) => (
                  <span
                    key={idx}
                    className="dust-mote"
                    style={{
                      left: `${mote.x}%`,
                      top: `${mote.y}%`,
                      width: `${mote.size}px`,
                      height: `${mote.size}px`,
                      animationDelay: `${mote.delay}s`,
                      animationDuration: `${mote.duration}s`,
                    }}
                  />
                ))}
              </div>
            </>
          )}
          {!media.hasSession ? (
            <div className="constellation-empty">Play a song to start Lyrics</div>
          ) : loadingLyrics ? (
            <div className="constellation-empty">Searching synced lyrics...</div>
          ) : lyrics.length === 0 && plainLyrics ? (
            <div className="plain-lyrics-scroll">
              {plainLyrics.split("\n").map((line, i) => (
                <p key={i} style={{ fontSize: `${15 * textScale}px` }}>
                  {line || "\u00A0"}
                </p>
              ))}
            </div>
          ) : lyrics.length === 0 ? (
            <div className="constellation-empty">
              <div className="empty-actions">
                <span>No synced lyrics found for this track</span>
                <div className="qm-pills">
                  <button type="button" onClick={() => fetchLyrics(true)}>
                    Retry Search
                  </button>
                  <button type="button" onClick={() => lrcInputRef.current?.click()}>
                    Import .lrc
                  </button>
                </div>
              </div>
            </div>
          ) : lyricMode === "classic" ? (
            <div className="classic-scroll-list" ref={classicListRef}>
              {lyrics.map((ln, idx) => (
                <button
                  key={idx}
                  type="button"
                  data-line-idx={idx}
                  className={`classic-scroll-item ${idx === activeIdx ? "active" : idx < activeIdx ? "past" : ""}`}
                  style={{ fontSize: `${(idx === activeIdx ? 21 : 16) * textScale}px` }}
                  onClick={() => seekTo(ln.timeMs)}
                >
                  {ln.text || "♪"}
                </button>
              ))}
            </div>
          ) : !activeLine ? (
            <div className="constellation-empty">♪</div>
          ) : lyricMode === "constellation" ? (
            <>
              <div className="constellation-plane-lingering">
                <svg className="constellation-lines is-lingering" viewBox="0 0 1000 1000" preserveAspectRatio="none">
                  {lingeringLayers.map((layer) =>
                    layer.nodes.map((node, i) => {
                      if (i === 0) return null;
                      const prev = layer.nodes[i - 1];
                      return (
                        <line
                          key={`prev-${layer.lineIdx}-line-${i}`}
                          x1={prev.x * 10}
                          y1={(prev.y - 2.2) * 10}
                          x2={node.x * 10}
                          y2={(node.y - 2.2) * 10}
                          vectorEffect="non-scaling-stroke"
                          className="lingering"
                        />
                      );
                    })
                  )}
                </svg>

                {lingeringLayers.map((layer) =>
                  layer.nodes.map((node, i) => {
                    const starSize = Math.round(Math.max(10, Math.min(22, 10 + (node.size - 0.72) * 8.5)));
                    return (
                      <div
                        key={`prev-${layer.lineIdx}-${i}`}
                        className="star-word lingering"
                        style={{
                          left: `${node.x}%`,
                          top: `${node.y}%`,
                          fontSize: `${(isFullscreen ? 22 : 19) * node.size * textScale}px`,
                        }}
                      >
                        <span className="star-dot"><FourPointStar size={starSize} /></span>
                        <span className="star-text">{node.word}</span>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="constellation-plane-active">
                <svg className="constellation-lines" viewBox="0 0 1000 1000" preserveAspectRatio="none">
                  <defs>
                    <filter id="line-glow" x="-20%" y="-20%" width="140%" height="140%">
                      <feGaussianBlur stdDeviation="4" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                  </defs>

                  {starNodes.map((node, i) => {
                    if (i === 0) return null;
                    const prev = starNodes[i - 1];
                    const segProg = Math.max(0, Math.min(1, wordFloatIdx - (i - 1)));
                    if (segProg <= 0) return null;
                    const x1 = prev.x * 10;
                    const y1 = (prev.y - 2.2) * 10;
                    const x2 = node.x * 10;
                    const y2 = (node.y - 2.2) * 10;
                    const curX = x1 + (x2 - x1) * segProg;
                    const curY = y1 + (y2 - y1) * segProg;
                    return (
                      <line
                        key={`${activeIdx}-line-${i}`}
                        x1={x1}
                        y1={y1}
                        x2={curX}
                        y2={curY}
                        vectorEffect="non-scaling-stroke"
                        filter="url(#line-glow)"
                        className="lit"
                      />
                    );
                  })}
                </svg>

                {starNodes.length > 0 && (() => {
                  const idxFloor = Math.min(starNodes.length - 1, Math.max(0, Math.floor(wordFloatIdx)));
                  const idxNext = Math.min(starNodes.length - 1, idxFloor + 1);
                  const frac = Math.max(0, Math.min(1, wordFloatIdx - idxFloor));
                  const a = starNodes[idxFloor];
                  const b = starNodes[idxNext];
                  const cometX = a.x + (b.x - a.x) * frac;
                  const cometY = a.y - 2.2 + (b.y - a.y) * frac;
                  return (
                    <div
                      className="comet-head"
                      style={{ left: `${cometX}%`, top: `${cometY}%` }}
                      aria-hidden="true"
                    >
                      <FourPointStar size={14} />
                    </div>
                  );
                })()}

                {starNodes.slice(0, Math.min(starNodes.length, Math.floor(wordFloatIdx) + 1)).map((node, i) => {
                  const isLit = i <= wordFloatIdx + 0.12;
                  const starSize = Math.round(Math.max(10, Math.min(22, 10 + (node.size - 0.72) * 8.5)));
                  return (
                    <div
                      key={`${activeIdx}-${i}`}
                      className={`star-word ${isLit ? "lit" : ""} ${node.size >= 1.45 ? "is-hero" : ""}`}
                      style={{
                        left: `${node.x}%`,
                        top: `${node.y}%`,
                        fontSize: `${(isFullscreen ? 22 : 19) * node.size * textScale}px`,
                      }}
                    >
                      <span className="star-dot"><FourPointStar size={starSize} /></span>
                      <span className="star-text">{node.word}</span>
                    </div>
                  );
                })}
              </div>
            </>
          ) : lyricMode === "typewriter" ? (
            <div className="classic-lyrics-view">
              <div
                className="classic-line active typewriter"
                style={{ fontSize: `${24 * textScale}px` }}
              >
                {activeLine.text.slice(
                  0,
                  Math.max(1, Math.ceil(activeLine.text.length * Math.min(1, lineProgress * 1.15)))
                )}
                <span className="tw-cursor">|</span>
              </div>
            </div>
          ) : (
            <div className="subtitle-lyrics-view">
              <div
                className="subtitle-line"
                style={{ fontSize: `${20 * textScale}px` }}
              >
                {activeLine.text}
              </div>
            </div>
          )}

          <div className={`lyrics-hover-dock ${!chromeVisible ? "is-hidden" : ""}`}>
            <span className="time-label">{formatTime(currentPosMs)}</span>
            {renderScrubber()}
            <span className="time-label">{hasDuration ? formatTime(media.durationMs) : "LIVE"}</span>
            <div className="transport-btns">
              <button type="button" onClick={() => sendAction("previous")} aria-label="Previous track" title="Previous">
                <IconPrev size={13} />
              </button>
              <button
                type="button"
                className="play-btn"
                onClick={() => sendAction("play_pause")}
                aria-label={media.isPlaying ? "Pause" : "Play"}
                title={media.isPlaying ? "Pause" : "Play"}
              >
                {media.isPlaying ? <IconPause size={13} /> : <IconPlay size={13} />}
              </button>
              <button type="button" onClick={() => sendAction("next")} aria-label="Next track" title="Next">
                <IconNext size={13} />
              </button>
            </div>
            <div className="sync-nudge" title="Bluetooth Lyrics Sync Offset">
              <button type="button" onClick={() => nudgeLyricsOffset(-200)} aria-label="Decrease lyrics offset">
                <IconMinus size={11} />
              </button>
              <span>{((settings.lyricsOffsetMs || 0) / 1000).toFixed(1)}s</span>
              <button type="button" onClick={() => nudgeLyricsOffset(200)} aria-label="Increase lyrics offset">
                <IconPlus size={11} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
