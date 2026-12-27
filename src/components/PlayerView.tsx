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

interface StarNode {
  word: string;
  x: number;
  y: number;
  size: number;
  wEst: number;
}

function buildConstellationNodes(
  line: LyricLine,
  lineSeed: number,
  regionShiftY = 0
): StarNode[] {
  const words = line.text.split(/\s+/).filter(Boolean);
  const n = words.length;
  if (n === 0) return [];

  const rng = mulberry32(lineSeed + line.timeMs);
  const pattern = Math.floor(rng() * 4);
  const baseAngle = rng() * Math.PI * 2;
  const flipX = rng() > 0.5 ? 1 : -1;
  const twoRows = n > 7;
  const placed: StarNode[] = [];

  for (let i = 0; i < n; i++) {
    const word = words[i];
    const clean = word.toLowerCase().replace(/[^a-z0-9]/g, "");
    const hasPunct = /[.,!?…]$/.test(word);
    const isFunc = FUNCTION_WORDS.has(clean) && !hasPunct;

    let size = 1.05;
    if (isFunc) {
      size = 0.68;
    } else if (word.length >= 6 || hasPunct || i === n - 1) {
      size = 1.42 + rng() * 0.34;
    } else {
      size = 1.0 + rng() * 0.22;
    }
    if (twoRows) size *= 0.86;

    const wEst = Math.max(6, word.length * 1.45 * size + 4);
    let bestX = 50;
    let bestY = 50;
    let bestScore = -1;

    for (let attempt = 0; attempt < 36; attempt++) {
      let cx = 50;
      let cy = 50;

      if (twoRows) {
        const half = Math.ceil(n / 2);
        const row = i < half ? 0 : 1;
        const rowIdx = row === 0 ? i : i - half;
        const rowLen = row === 0 ? half : n - half;
        const t = rowLen <= 1 ? 0.5 : rowIdx / (rowLen - 1);
        cx = (flipX > 0 ? 15 + t * 70 : 85 - t * 70) + (rng() - 0.5) * 9;
        cy = (row === 0 ? 31 : 61) + (rng() - 0.5) * 14;
      } else if (pattern === 0) {
        cx = 14 + rng() * 72;
        cy = 20 + rng() * 54;
      } else if (pattern === 1) {
        const t = i / Math.max(1, n - 1);
        const ang = baseAngle + t * Math.PI * 2.0 * flipX;
        const rad = 11 + t * 27 + (rng() - 0.5) * 7;
        cx = 50 + Math.cos(ang) * rad * 1.15;
        cy = 48 + Math.sin(ang) * rad * 0.82;
      } else if (pattern === 2) {
        const t = n === 1 ? 0.5 : i / (n - 1);
        const startX = flipX > 0 ? 16 : 84;
        const endX = flipX > 0 ? 84 : 16;
        cx = startX + (endX - startX) * t + (rng() - 0.5) * 15;
        cy = 22 + (1 - t) * 48 + (rng() - 0.5) * 18;
      } else {
        cx = 16 + rng() * 68;
        cy = 20 + rng() * 54;
      }

      cy += regionShiftY;
      const minX = Math.max(10, wEst * 0.55 + 3);
      const maxX = Math.min(90, 97 - wEst * 0.55);
      cx = Math.max(minX, Math.min(maxX, cx));
      cy = Math.max(16, Math.min(76, cy));

      let minClearance = 999;
      for (const p of placed) {
        const reqX = (wEst + p.wEst) * 0.52;
        const reqY = 12 * Math.max(size, p.size);
        const dx = Math.abs(cx - p.x) / reqX;
        const dy = Math.abs(cy - p.y) / reqY;
        const sep = Math.max(dx, dy);
        if (sep < minClearance) minClearance = sep;
      }

      if (minClearance >= 1.12) {
        bestX = cx;
        bestY = cy;
        break;
      }
      if (minClearance > bestScore) {
        bestScore = minClearance;
        bestX = cx;
        bestY = cy;
      }
    }

    placed.push({ word, x: bestX, y: bestY, size, wEst });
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
    if (!media.isPlaying) return;
    const intervalMs = expanded && tab === "lyrics" ? 90 : 250;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [media.isPlaying, expanded, tab]);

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
      if (lyrics[i].timeMs <= lyricClockMs + 120) {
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
  const prevRawLine = activeIdx > 0 ? lyrics[activeIdx - 1] : null;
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

  const prevLingeringLine = useMemo(() => {
    if (!prevRawLine || !prevRawLine.text.trim()) return null;
    if (lyricClockMs - prevRawLine.timeMs > 8500) return null;
    return prevRawLine;
  }, [prevRawLine, lyricClockMs]);

  const starNodes: StarNode[] = useMemo(() => {
    if (!activeLine) return [];
    return buildConstellationNodes(activeLine, activeIdx * 97 + 13, 0);
  }, [activeLine, activeIdx]);

  const prevStarNodes: StarNode[] = useMemo(() => {
    if (!prevLingeringLine) return [];
    const shift = activeIdx % 2 === 0 ? -12 : 12;
    return buildConstellationNodes(prevLingeringLine, (activeIdx - 1) * 97 + 13, shift);
  }, [prevLingeringLine, activeIdx]);

  const lineProgress = useMemo(() => {
    if (!activeLine) return 0;
    const rawEnd = nextLine ? nextLine.timeMs : activeLine.timeMs + 3500;
    const cappedEnd = Math.min(rawEnd, activeLine.timeMs + 5500);
    const span = Math.max(800, cappedEnd - activeLine.timeMs);
    return Math.max(0, Math.min(1, (lyricClockMs - activeLine.timeMs) / span));
  }, [activeLine, nextLine, lyricClockMs]);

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
            type="button"
            className={`lyrics-pill ${menuOpen ? "active" : ""}`}
            onClick={() => setMenuOpen((v) => !v)}
            title="Quick Menu"
          >
            •••
          </button>
          {expanded && (
            <>
              <button
                type="button"
                className={`lyrics-pill ${tab === "lyrics" ? "active" : ""}`}
                onClick={() => openExpanded("lyrics")}
              >
                ✦ Lyrics
              </button>
              <button
                type="button"
                className={`lyrics-pill ${tab === "artwork" ? "active" : ""}`}
                onClick={() => openExpanded("artwork")}
              >
                ◈ Art
              </button>
              <button
                type="button"
                className={`lyrics-pill ${isFullscreen ? "active" : ""}`}
                onClick={toggleFullscreen}
                title="Toggle Fullscreen (Esc to exit)"
              >
                ⛶
              </button>
            </>
          )}
          <button type="button" className="win-close-btn" onClick={minimizePlayer} title="Minimize">
            ─
          </button>
          <button type="button" className="win-close-btn" onClick={hidePlayer} title="Hide">
            ✕
          </button>
        </div>
      </div>

      {ipcError && (
        <div className="error-toast" onClick={() => setIpcError(null)}>
          {ipcError}
        </div>
      )}

      {menuOpen && (
        <div className="quick-menu-popover">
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
            <input
              type="range"
              min={0.75}
              max={1.45}
              step={0.05}
              value={textScale}
              onChange={(e) => setTextScale(parseFloat(e.target.value))}
            />
          </div>

          <label className="qm-toggle">
            <span>Auto Sync Colors</span>
            <input
              type="checkbox"
              checked={settings.autoAlbumColors}
              onChange={(e) => updateSettingFlag("autoAlbumColors", e.target.checked)}
            />
          </label>
          <label className="qm-toggle">
            <span>Keep Screen Awake</span>
            <input
              type="checkbox"
              checked={settings.keepScreenAwake}
              onChange={(e) => updateSettingFlag("keepScreenAwake", e.target.checked)}
            />
          </label>
          <label className="qm-toggle">
            <span>High Contrast</span>
            <input
              type="checkbox"
              checked={highContrast}
              onChange={(e) => setHighContrast(e.target.checked)}
            />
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
              <button type="button" onClick={() => sendAction("previous")} title="Previous">
                ⏮
              </button>
              <button
                type="button"
                className="play-btn"
                onClick={() => sendAction("play_pause")}
                title={media.isPlaying ? "Pause" : "Play"}
              >
                {media.isPlaying ? "⏸" : "▶"}
              </button>
              <button type="button" onClick={() => sendAction("next")} title="Next">
                ⏭
              </button>
            </div>
            <button
              type="button"
              className="mini-lyrics-pill"
              onClick={() => openExpanded("lyrics")}
            >
              ✦ Lyrics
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
                <button type="button" onClick={() => sendAction("previous")} title="Previous">
                  ⏮
                </button>
                <button type="button" onClick={() => seekTo(currentPosMs - 15000)} title="-15s">
                  -15
                </button>
                <button
                  type="button"
                  className="play-btn"
                  onClick={() => sendAction("play_pause")}
                  title={media.isPlaying ? "Pause" : "Play"}
                >
                  {media.isPlaying ? "⏸" : "▶"}
                </button>
                <button type="button" onClick={() => seekTo(currentPosMs + 15000)} title="+15s">
                  +15
                </button>
                <button type="button" onClick={() => sendAction("next")} title="Next">
                  ⏭
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="constellation-stage" style={{ fontFamily: "var(--lyric-font)" }}>
          <div className="nebula-glow" aria-hidden="true" />
          <div className="bg-starfield" aria-hidden="true">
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
              <svg className="constellation-lines" viewBox="0 0 100 100" preserveAspectRatio="none">
                <defs>
                  <filter id="line-glow" x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="0.55" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {prevStarNodes.map((node, i) => {
                  if (i === 0) return null;
                  const prev = prevStarNodes[i - 1];
                  return (
                    <line
                      key={`prev-${activeIdx - 1}-line-${i}`}
                      x1={prev.x}
                      y1={prev.y}
                      x2={node.x}
                      y2={node.y}
                      vectorEffect="non-scaling-stroke"
                      className="lingering"
                    />
                  );
                })}

                {starNodes.map((node, i) => {
                  if (i === 0) return null;
                  const prev = starNodes[i - 1];
                  const segWord = activeLine.words?.[i];
                  const lit = segWord
                    ? lyricClockMs >= segWord.timeMs
                    : lineProgress >= (i / Math.max(1, starNodes.length)) * 0.85;
                  return (
                    <line
                      key={`${activeIdx}-line-${i}`}
                      x1={prev.x}
                      y1={prev.y}
                      x2={node.x}
                      y2={node.y}
                      vectorEffect="non-scaling-stroke"
                      filter={lit ? "url(#line-glow)" : undefined}
                      className={lit ? "lit" : ""}
                    />
                  );
                })}
              </svg>

              {prevStarNodes.map((node, i) => (
                <div
                  key={`prev-${activeIdx - 1}-${i}`}
                  className="star-word lingering"
                  style={{
                    left: `${node.x}%`,
                    top: `${node.y}%`,
                    fontSize: `${15 * node.size * textScale}px`,
                  }}
                >
                  <span className="star-dot">✦</span>
                  <span className="star-text">{node.word}</span>
                </div>
              ))}

              {starNodes.map((node, i) => {
                const wordTs = activeLine.words?.[i];
                const isLit = wordTs
                  ? lyricClockMs >= wordTs.timeMs
                  : lineProgress >= (i / Math.max(1, starNodes.length)) * 0.88;
                return (
                  <div
                    key={`${activeIdx}-${i}`}
                    className={`star-word ${isLit ? "lit" : ""}`}
                    style={{
                      left: `${node.x}%`,
                      top: `${node.y}%`,
                      fontSize: `${15 * node.size * textScale}px`,
                    }}
                  >
                    <span className="star-dot">✦</span>
                    <span className="star-text">{node.word}</span>
                  </div>
                );
              })}

              {nextLine && nextLine.text.trim() && (
                <div className="constellation-next">{nextLine.text}</div>
              )}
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
              <button type="button" onClick={() => sendAction("previous")} title="Previous">
                ⏮
              </button>
              <button
                type="button"
                className="play-btn"
                onClick={() => sendAction("play_pause")}
                title={media.isPlaying ? "Pause" : "Play"}
              >
                {media.isPlaying ? "⏸" : "▶"}
              </button>
              <button type="button" onClick={() => sendAction("next")} title="Next">
                ⏭
              </button>
            </div>
            <div className="sync-nudge" title="Bluetooth Lyrics Sync Offset">
              <button type="button" onClick={() => nudgeLyricsOffset(-200)}>
                −
              </button>
              <span>{((settings.lyricsOffsetMs || 0) / 1000).toFixed(1)}s</span>
              <button type="button" onClick={() => nudgeLyricsOffset(200)}>
                +
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
