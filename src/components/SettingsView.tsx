import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppSettings,
  COLOR_PRESETS,
  CustomPreset,
  DEFAULT_MEDIA,
  DEFAULT_SETTINGS,
  EdgeFlags,
  GlowMode,
  GradientType,
  MediaInfo,
  MonitorInfo,
  PlaybackTick,
} from "../types";

function isValidHex(val: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

export function SettingsView() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [media, setMedia] = useState<MediaInfo>(DEFAULT_MEDIA);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [launchAtStartup, setLaunchAtStartup] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [ipcError, setIpcError] = useState<string | null>(null);
  const [newPresetName, setNewPresetName] = useState("");
  const commitTimerRef = useRef<number | null>(null);

  const refreshMonitors = () => {
    invoke<MonitorInfo[]>("get_monitors")
      .then(setMonitors)
      .catch((e) => setIpcError(String(e)));
  };

  useEffect(() => {
    invoke<AppSettings>("get_settings")
      .then((s) => {
        setSettings(s);
        setLoaded(true);
      })
      .catch((e) => {
        setIpcError(String(e));
        setLoaded(true);
      });

    invoke<MediaInfo>("get_media_info").then(setMedia).catch((e) => setIpcError(String(e)));
    invoke<boolean>("get_launch_at_startup").then(setLaunchAtStartup).catch((e) => setIpcError(String(e)));
    refreshMonitors();

    let unlistenSettings: (() => void) | undefined;
    let unlistenMedia: (() => void) | undefined;
    let unlistenTick: (() => void) | undefined;
    let unlistenMonitors: (() => void) | undefined;

    listen<AppSettings>("settings-updated", (event) => {
      setSettings(event.payload);
    }).then((fn) => {
      unlistenSettings = fn;
    });

    listen<MediaInfo>("media-updated", (event) => {
      setMedia(event.payload);
    }).then((fn) => {
      unlistenMedia = fn;
    });

    listen<PlaybackTick>("playback-tick", (event) => {
      setMedia((prev) => ({ ...prev, ...event.payload }));
    }).then((fn) => {
      unlistenTick = fn;
    });

    listen<MonitorInfo[]>("monitors-changed", (event) => {
      setMonitors(event.payload);
    }).then((fn) => {
      unlistenMonitors = fn;
    });

    return () => {
      unlistenSettings?.();
      unlistenMedia?.();
      unlistenTick?.();
      unlistenMonitors?.();
      if (commitTimerRef.current) window.clearTimeout(commitTimerRef.current);
    };
  }, []);

  const commit = (next: AppSettings, debounce = false) => {
    setSettings(next);
    if (commitTimerRef.current) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    if (debounce) {
      commitTimerRef.current = window.setTimeout(() => {
        invoke<AppSettings>("update_settings", { newSettings: next }).catch((e) =>
          setIpcError(String(e))
        );
      }, 40);
    } else {
      invoke<AppSettings>("update_settings", { newSettings: next }).catch((e) =>
        setIpcError(String(e))
      );
    }
  };

  const patch = <K extends keyof AppSettings>(
    key: K,
    value: AppSettings[K],
    debounce = false
  ) => {
    commit({ ...settings, [key]: value }, debounce);
  };

  const toggleEdge = (edge: keyof EdgeFlags) => {
    const cur = settings.edges ?? { top: true, right: true, bottom: true, left: true };
    patch("edges", { ...cur, [edge]: !cur[edge] });
  };

  const setMonitorMultiplier = (monId: string, val: number) => {
    const nextMap = { ...(settings.monitorMultipliers ?? {}), [monId]: val };
    patch("monitorMultipliers", nextMap, true);
  };

  const handleSavePreset = () => {
    const name = newPresetName.trim() || `Custom ${(settings.customPresets?.length || 0) + 1}`;
    const preset: CustomPreset = {
      id: `custom-${Date.now()}`,
      name,
      primaryColor: settings.primaryColor,
      secondaryColor: settings.secondaryColor,
      gradientType: settings.gradientType,
    };
    patch("customPresets", [...(settings.customPresets ?? []), preset]);
    setNewPresetName("");
  };

  const handleDeletePreset = (id: string) => {
    patch(
      "customPresets",
      (settings.customPresets ?? []).filter((p) => p.id !== id)
    );
  };

  const handleExportPresets = () => {
    const blob = new Blob([JSON.stringify(settings.customPresets ?? [], null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "bezel-presets.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleMonitorToggle = (monitorId: string, enabled: boolean) => {
    invoke<AppSettings>("toggle_monitor", { monitorId, enabled })
      .then((updated) => {
        setSettings(updated);
        refreshMonitors();
      })
      .catch((e) => setIpcError(String(e)));
  };

  const handleReset = () => {
    invoke<AppSettings>("reset_settings")
      .then((defaults) => {
        setSettings(defaults);
        refreshMonitors();
      })
      .catch((e) => setIpcError(String(e)));
  };

  const activePrimary =
    settings.autoAlbumColors && media.hasSession
      ? media.primaryColor
      : settings.primaryColor;
  const activeSecondary =
    settings.autoAlbumColors && media.hasSession
      ? media.secondaryColor
      : settings.secondaryColor;

  const sendMediaAction = (action: "play_pause" | "next" | "previous") => {
    invoke("media_transport", { action }).catch((e) => setIpcError(String(e)));
  };

  if (!loaded) {
    return <div className="settings-shell" />;
  }

  const colorsLockedByAlbum = settings.autoAlbumColors && media.hasSession;
  const edges = settings.edges ?? { top: true, right: true, bottom: true, left: true };
  const allPresets = [...COLOR_PRESETS, ...(settings.customPresets ?? [])];

  return (
    <div
      className="settings-shell"
      style={
        {
          "--accent-1": activePrimary,
          "--accent-2": activeSecondary,
        } as React.CSSProperties
      }
    >
      <div className="ambient-backdrop" />

      <header className="settings-header">
        <div className="brand">
          <div className="brand-dots" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
          <div>
            <h1>Bezel</h1>
            <p className="subtitle">Ambient screen rim lighting</p>
          </div>
        </div>

        <button
          type="button"
          className={`power-pill ${settings.enabled ? "on" : "off"}`}
          onClick={() => patch("enabled", !settings.enabled)}
        >
          <span className="power-dot" />
          {settings.enabled ? "Active" : "Paused"}
        </button>
      </header>

      {ipcError && (
        <div className="error-toast" onClick={() => setIpcError(null)}>
          {ipcError}
        </div>
      )}

      <main className="settings-content">
        {!settings.seenWelcome && (
          <section className="glass-card welcome-card">
            <div className="card-head">
              <h2>Welcome to Bezel</h2>
              <button
                type="button"
                className="text-btn"
                onClick={() => patch("seenWelcome", true)}
              >
                Got it
              </button>
            </div>
            <p className="welcome-copy">
              Play any track to sync album colors &amp; beat pulse. Use{" "}
              <code>Ctrl+Alt+G</code> to toggle glow and <code>Ctrl+Alt+P</code> for the
              Mini Player &amp; Constellation Lyrics.
            </p>
          </section>
        )}

        <section className="glass-card now-playing-card">
          <div className="card-head">
            <h2>Now Playing</h2>
            <div className="card-head-actions">
              <button
                type="button"
                className="mini-player-btn"
                onClick={() => invoke("open_mini_player").catch((e) => setIpcError(String(e)))}
              >
                Mini Player
              </button>
              <label className="auto-sync-toggle">
                <span>Auto Sync</span>
                <span className="switch">
                  <input
                    type="checkbox"
                    checked={settings.autoAlbumColors}
                    onChange={(e) => patch("autoAlbumColors", e.target.checked)}
                  />
                  <span className="switch-track" />
                </span>
              </label>
            </div>
          </div>

          {media.hasSession ? (
            <div className="now-playing-body">
              <div className="cover-thumb">
                {media.coverDataUrl ? (
                  <img src={media.coverDataUrl} alt={media.title} />
                ) : (
                  <div className="cover-placeholder" />
                )}
              </div>
              <div className="track-meta">
                <div className="track-title" title={media.title}>
                  {media.title || "Unknown Track"}
                </div>
                <div className="track-artist" title={media.artist}>
                  {media.artist || "Unknown Artist"}
                </div>
                <div className="extracted-swatches">
                  <span
                    className="swatch-dot"
                    style={{ background: media.primaryColor }}
                    title={`Primary ${media.primaryColor}`}
                  />
                  <span
                    className="swatch-dot"
                    style={{ background: media.secondaryColor }}
                    title={`Secondary ${media.secondaryColor}`}
                  />
                </div>
              </div>
              <div className="transport-btns">
                <button
                  type="button"
                  title="Previous"
                  onClick={() => sendMediaAction("previous")}
                >
                  ⏮
                </button>
                <button
                  type="button"
                  className="play-btn"
                  title={media.isPlaying ? "Pause" : "Play"}
                  onClick={() => sendMediaAction("play_pause")}
                >
                  {media.isPlaying ? "⏸" : "▶"}
                </button>
                <button
                  type="button"
                  title="Next"
                  onClick={() => sendMediaAction("next")}
                >
                  ⏭
                </button>
              </div>
            </div>
          ) : (
            <div className="now-playing-empty">
              Play a track in BitChord, Spotify, Apple Music, or your browser to sync album colors.
            </div>
          )}
        </section>

        <section className={`glass-card ${colorsLockedByAlbum ? "is-dimmed" : ""}`}>
          <div className="card-head">
            <h2>Mood Presets</h2>
            <div className="card-head-actions">
              {colorsLockedByAlbum && <span className="badge-pill">Synced to Album</span>}
              {(settings.customPresets?.length || 0) > 0 && (
                <button type="button" className="text-btn" onClick={handleExportPresets}>
                  Export
                </button>
              )}
            </div>
          </div>
          <div className="preset-grid">
            {allPresets.map((preset) => {
              const isCustom = preset.id.startsWith("custom-");
              const isSelected =
                settings.primaryColor.toLowerCase() === preset.primaryColor.toLowerCase() &&
                settings.secondaryColor.toLowerCase() === preset.secondaryColor.toLowerCase() &&
                settings.gradientType === preset.gradientType;
              return (
                <div key={preset.id} className="preset-chip-wrap">
                  <button
                    type="button"
                    className={`preset-chip ${isSelected ? "active" : ""}`}
                    onClick={() =>
                      commit({
                        ...settings,
                        autoAlbumColors: false,
                        primaryColor: preset.primaryColor,
                        secondaryColor: preset.secondaryColor,
                        gradientType: preset.gradientType,
                      })
                    }
                  >
                    <span
                      className="preset-swatch"
                      style={{
                        background:
                          preset.gradientType === "twoColor"
                            ? `linear-gradient(135deg, ${preset.primaryColor}, ${preset.secondaryColor})`
                            : preset.primaryColor,
                      }}
                    />
                    <span className="preset-name">{preset.name}</span>
                  </button>
                  {isCustom && (
                    <button
                      type="button"
                      className="preset-del-btn"
                      onClick={() => handleDeletePreset(preset.id)}
                      title="Delete custom preset"
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="custom-preset-bar">
            <input
              type="text"
              className="hex-input"
              placeholder="Preset name..."
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
            />
            <button type="button" className="mini-player-btn" onClick={handleSavePreset}>
              Save Current
            </button>
          </div>
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h2>Animation &amp; Color</h2>
            <div className="card-head-actions">
              {colorsLockedByAlbum && <span className="badge-pill">Album Colors</span>}
              <button
                type="button"
                className="mini-player-btn"
                onClick={() => invoke("trigger_test_beat").catch((e) => setIpcError(String(e)))}
              >
                Test Beat
              </button>
            </div>
          </div>

          <div className="control-row">
            <span className="control-label">Animation</span>
            <div className="segmented">
              {(
                [
                  { id: "musicSync", label: "Music Sync" },
                  { id: "ambient", label: "Ambient" },
                  { id: "cyclic", label: "Cyclic" },
                  { id: "breathe", label: "Breathe" },
                  { id: "static", label: "Static" },
                ] as { id: GlowMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={settings.mode === m.id ? "active" : ""}
                  onClick={() => patch("mode", m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="control-row">
            <span className="control-label">Gradient</span>
            <div className="segmented">
              {(
                [
                  { id: "twoColor", label: "2 Colors" },
                  { id: "oneColor", label: "1 Color" },
                ] as { id: GradientType; label: string }[]
              ).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={settings.gradientType === g.id ? "active" : ""}
                  onClick={() => patch("gradientType", g.id)}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          <div className={`color-pickers ${colorsLockedByAlbum ? "is-dimmed" : ""}`}>
            <label className="color-field">
              <span>Primary</span>
              <div className="color-input-wrap">
                <input
                  type="color"
                  value={settings.primaryColor}
                  onChange={(e) =>
                    commit({ ...settings, autoAlbumColors: false, primaryColor: e.target.value })
                  }
                />
                <input
                  type="text"
                  className="hex-code-input"
                  value={settings.primaryColor.toUpperCase()}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (isValidHex(v)) {
                      commit({ ...settings, autoAlbumColors: false, primaryColor: v });
                    } else {
                      setSettings((s) => ({ ...s, primaryColor: v }));
                    }
                  }}
                />
              </div>
            </label>

            {settings.gradientType === "twoColor" && (
              <label className="color-field">
                <span>Secondary</span>
                <div className="color-input-wrap">
                  <input
                    type="color"
                    value={settings.secondaryColor}
                    onChange={(e) =>
                      commit({
                        ...settings,
                        autoAlbumColors: false,
                        secondaryColor: e.target.value,
                      })
                    }
                  />
                  <input
                    type="text"
                    className="hex-code-input"
                    value={settings.secondaryColor.toUpperCase()}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (isValidHex(v)) {
                        commit({ ...settings, autoAlbumColors: false, secondaryColor: v });
                      } else {
                        setSettings((s) => ({ ...s, secondaryColor: v }));
                      }
                    }}
                  />
                </div>
              </label>
            )}
          </div>
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h2>Shape the Light</h2>
            <button type="button" className="text-btn" onClick={handleReset}>
              Reset
            </button>
          </div>

          <div className="control-row">
            <span className="control-label">Active Edges</span>
            <div className="segmented">
              {(["top", "right", "bottom", "left"] as (keyof EdgeFlags)[]).map((edge) => (
                <button
                  key={edge}
                  type="button"
                  className={edges[edge] ? "active" : ""}
                  onClick={() => toggleEdge(edge)}
                >
                  {edge[0].toUpperCase() + edge.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <SliderRow
            label="Thickness"
            value={settings.thickness}
            min={2}
            max={48}
            step={1}
            unit="px"
            onChange={(v) => patch("thickness", v, true)}
          />
          <SliderRow
            label="Glow Spread"
            value={Math.round(settings.glow * 100)}
            min={10}
            max={100}
            step={1}
            unit="%"
            onChange={(v) => patch("glow", v / 100, true)}
          />
          <SliderRow
            label="Opacity"
            value={Math.round(settings.opacity * 100)}
            min={10}
            max={100}
            step={1}
            unit="%"
            onChange={(v) => patch("opacity", v / 100, true)}
          />
          {settings.mode !== "static" && (
            <SliderRow
              label="Speed"
              value={settings.speed}
              min={0.2}
              max={2.5}
              step={0.1}
              unit="x"
              onChange={(v) => patch("speed", v, true)}
            />
          )}
          <SliderRow
            label="Corner Radius"
            value={settings.cornerRadius}
            min={0}
            max={40}
            step={1}
            unit="px"
            onChange={(v) => patch("cornerRadius", v, true)}
          />
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h2>Displays ({monitors.length})</h2>
            <button type="button" className="text-btn" onClick={refreshMonitors}>
              Refresh
            </button>
          </div>
          <div className="monitor-list">
            {monitors.map((mon) => {
              const mult = settings.monitorMultipliers?.[mon.id] ?? 1.0;
              return (
                <div key={mon.id} className="monitor-block">
                  <div className="monitor-row">
                    <div className="monitor-meta">
                      <span className="monitor-name">{mon.name}</span>
                      <span className="monitor-res">
                        {mon.width} × {mon.height} · {Math.round(mon.scaleFactor * 100)}%
                      </span>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={mon.enabled}
                        onChange={(e) => handleMonitorToggle(mon.id, e.target.checked)}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                  {mon.enabled && (
                    <div className="monitor-gain-row">
                      <span>Brightness</span>
                      <input
                        type="range"
                        min={0.3}
                        max={1.5}
                        step={0.05}
                        value={mult}
                        onChange={(e) => setMonitorMultiplier(mon.id, parseFloat(e.target.value))}
                      />
                      <span className="slider-val">{Math.round(mult * 100)}%</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h2>Behavior</h2>
          </div>
          <div className="monitor-row">
            <div className="monitor-meta">
              <span className="monitor-name">Taskbar-Aware Bottom Edge</span>
              <span className="monitor-res">Inset glow above the Windows taskbar</span>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.taskbarInset}
                onChange={(e) => patch("taskbarInset", e.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>
          <div className="monitor-row">
            <div className="monitor-meta">
              <span className="monitor-name">Pause in Fullscreen</span>
              <span className="monitor-res">
                Auto-hide glow per display during fullscreen games &amp; videos
              </span>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.pauseOnFullscreen}
                onChange={(e) => patch("pauseOnFullscreen", e.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>
          <div className="monitor-row">
            <div className="monitor-meta">
              <span className="monitor-name">Keep Screen Awake</span>
              <span className="monitor-res">Prevent display sleep while music is playing</span>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.keepScreenAwake}
                onChange={(e) => patch("keepScreenAwake", e.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>
          <div className="monitor-row">
            <div className="monitor-meta">
              <span className="monitor-name">Launch at Windows Startup</span>
              <span className="monitor-res">Start Bezel minimized in the system tray</span>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={launchAtStartup}
                onChange={(e) => {
                  const next = e.target.checked;
                  setLaunchAtStartup(next);
                  invoke<boolean>("set_launch_at_startup", { enabled: next })
                    .then(setLaunchAtStartup)
                    .catch((e) => {
                      setLaunchAtStartup(!next);
                      setIpcError(String(e));
                    });
                }}
              />
              <span className="switch-track" />
            </label>
          </div>
        </section>
      </main>

      <footer className="settings-footer">
        Ctrl+Alt+G Toggle Glow · Ctrl+Alt+P Mini Player · Closing keeps Bezel in tray
      </footer>
    </div>
  );
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (val: number) => void;
}

function SliderRow({ label, value, min, max, step, unit, onChange }: SliderRowProps) {
  return (
    <label className="slider-row">
      <div className="slider-top">
        <span>{label}</span>
        <span className="slider-val">
          {Number.isInteger(step) ? value : value.toFixed(1)}
          {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </label>
  );
}
