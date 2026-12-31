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
import {
  IconClose,
  IconNext,
  IconPause,
  IconPlay,
  IconPlus,
  IconPrev,
} from "./Icons";

type SettingsTab = "light" | "displays" | "system";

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
  const [activeTab, setActiveTab] = useState<SettingsTab>("light");
  const [confirmReset, setConfirmReset] = useState(false);
  const commitTimerRef = useRef<number | null>(null);
  const lastValidPrimaryRef = useRef(DEFAULT_SETTINGS.primaryColor);
  const lastValidSecondaryRef = useRef(DEFAULT_SETTINGS.secondaryColor);

  const refreshMonitors = () => {
    invoke<MonitorInfo[]>("get_monitors")
      .then(setMonitors)
      .catch((e) => setIpcError(String(e)));
  };

  useEffect(() => {
    invoke<AppSettings>("get_settings")
      .then((s) => {
        setSettings(s);
        if (isValidHex(s.primaryColor)) lastValidPrimaryRef.current = s.primaryColor;
        if (isValidHex(s.secondaryColor)) lastValidSecondaryRef.current = s.secondaryColor;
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
      if (isValidHex(event.payload.primaryColor)) {
        lastValidPrimaryRef.current = event.payload.primaryColor;
      }
      if (isValidHex(event.payload.secondaryColor)) {
        lastValidSecondaryRef.current = event.payload.secondaryColor;
      }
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

  const commit = (next: AppSettings, debounce = false) => {
    setSettings(next);
    if (isValidHex(next.primaryColor)) lastValidPrimaryRef.current = next.primaryColor;
    if (isValidHex(next.secondaryColor)) lastValidSecondaryRef.current = next.secondaryColor;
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
    const idx = (settings.customPresets?.length || 0) + 1;
    const preset: CustomPreset = {
      id: `custom-${Date.now()}`,
      name: `Custom ${idx}`,
      primaryColor: settings.primaryColor,
      secondaryColor: settings.secondaryColor,
      gradientType: settings.gradientType,
    };
    patch("customPresets", [...(settings.customPresets ?? []), preset]);
  };

  const handleDeletePreset = (id: string) => {
    patch(
      "customPresets",
      (settings.customPresets ?? []).filter((p) => p.id !== id)
    );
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
        lastValidPrimaryRef.current = defaults.primaryColor;
        lastValidSecondaryRef.current = defaults.secondaryColor;
        setConfirmReset(false);
        refreshMonitors();
      })
      .catch((e) => setIpcError(String(e)));
  };

  const sendMediaAction = (action: "play_pause" | "next" | "previous") => {
    invoke("media_transport", { action }).catch((e) => setIpcError(String(e)));
  };

  if (!loaded) {
    return (
      <div className="settings-shell">
        <div className="settings-loading" role="status" aria-live="polite">
          Loading Bezel…
        </div>
      </div>
    );
  }

  const activePrimary =
    settings.autoAlbumColors && media.hasSession
      ? media.primaryColor
      : settings.primaryColor;
  const activeSecondary =
    settings.autoAlbumColors && media.hasSession
      ? media.secondaryColor
      : settings.secondaryColor;

  const colorsLockedByAlbum = settings.autoAlbumColors && media.hasSession;
  const edges = settings.edges ?? { top: true, right: true, bottom: true, left: true };
  const allPresets = [...COLOR_PRESETS, ...(settings.customPresets ?? [])];
  const primaryHexInvalid = !isValidHex(settings.primaryColor);
  const secondaryHexInvalid = !isValidHex(settings.secondaryColor);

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
          <h1>Bezel</h1>
        </div>

        <label className="switch" title={settings.enabled ? "Disable glow" : "Enable glow"}>
          <input
            type="checkbox"
            aria-label="Enable ambient glow"
            checked={settings.enabled}
            onChange={(e) => patch("enabled", e.target.checked)}
          />
          <span className="switch-track" />
        </label>
      </header>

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

      <div className="now-playing-bar">
        <div className="cover-thumb">
          {media.hasSession && media.coverDataUrl ? (
            <img src={media.coverDataUrl} alt={media.title} />
          ) : (
            <div className="cover-placeholder" />
          )}
        </div>

        <div className="track-meta">
          <div className="track-title" title={media.hasSession ? media.title : "No media playing"}>
            {media.hasSession ? media.title || "Unknown Track" : "No media playing"}
          </div>
          <div className="track-artist" title={media.hasSession ? media.artist : "Play audio to sync"}>
            {media.hasSession ? media.artist || "Unknown Artist" : "Play audio to sync"}
          </div>
        </div>

        <div className="now-playing-controls">
          <div className="transport-btns">
            <button
              type="button"
              title="Previous"
              aria-label="Previous track"
              disabled={!media.hasSession}
              onClick={() => sendMediaAction("previous")}
            >
              <IconPrev size={13} />
            </button>
            <button
              type="button"
              className="play-btn"
              title={media.isPlaying ? "Pause" : "Play"}
              aria-label={media.isPlaying ? "Pause" : "Play"}
              disabled={!media.hasSession}
              onClick={() => sendMediaAction("play_pause")}
            >
              {media.isPlaying ? <IconPause size={13} /> : <IconPlay size={13} />}
            </button>
            <button
              type="button"
              title="Next"
              aria-label="Next track"
              disabled={!media.hasSession}
              onClick={() => sendMediaAction("next")}
            >
              <IconNext size={13} />
            </button>
          </div>

          <button
            type="button"
            className="util-btn"
            onClick={() => invoke("open_mini_player").catch((e) => setIpcError(String(e)))}
          >
            Player
          </button>

          <label className="auto-toggle" title="Sync colors from album art">
            <span>Auto</span>
            <span className="switch switch-sm">
              <input
                type="checkbox"
                aria-label="Auto sync colors from album art"
                checked={settings.autoAlbumColors}
                onChange={(e) => patch("autoAlbumColors", e.target.checked)}
              />
              <span className="switch-track" />
            </span>
          </label>
        </div>
      </div>

      <nav className="tab-bar" role="tablist" aria-label="Settings sections">
        {(
          [
            { id: "light", label: "Light" },
            { id: "displays", label: "Displays" },
            { id: "system", label: "System" },
          ] as { id: SettingsTab; label: string }[]
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={`tab-btn ${activeTab === t.id ? "active" : ""}`}
            onClick={() => {
              setActiveTab(t.id);
              setConfirmReset(false);
            }}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main className="settings-content">
        {activeTab === "light" && (
          <>
            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Animation</span>
                <button
                  type="button"
                  className="subtle-btn"
                  onClick={() => invoke("trigger_test_beat").catch((e) => setIpcError(String(e)))}
                >
                  Test
                </button>
              </div>
              <div className="mode-grid">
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
                    className={`mode-btn ${settings.mode === m.id ? "active" : ""}`}
                    onClick={() => patch("mode", m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </section>

            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Presets</span>
              </div>
              <div className={`swatch-row ${colorsLockedByAlbum ? "is-dimmed" : ""}`}>
                {allPresets.map((preset) => {
                  const isCustom = preset.id.startsWith("custom-");
                  const isSelected =
                    !colorsLockedByAlbum &&
                    settings.primaryColor.toLowerCase() === preset.primaryColor.toLowerCase() &&
                    settings.secondaryColor.toLowerCase() === preset.secondaryColor.toLowerCase() &&
                    settings.gradientType === preset.gradientType;
                  return (
                    <div key={preset.id} className="swatch-item">
                      <button
                        type="button"
                        className={`swatch-circle ${isSelected ? "active" : ""}`}
                        title={preset.name}
                        aria-label={`Apply preset ${preset.name}`}
                        style={{
                          background:
                            preset.gradientType === "twoColor"
                              ? `linear-gradient(135deg, ${preset.primaryColor}, ${preset.secondaryColor})`
                              : preset.primaryColor,
                        }}
                        onClick={() =>
                          commit({
                            ...settings,
                            autoAlbumColors: false,
                            primaryColor: preset.primaryColor,
                            secondaryColor: preset.secondaryColor,
                            gradientType: preset.gradientType,
                          })
                        }
                      />
                      {isCustom && (
                        <button
                          type="button"
                          className="swatch-del"
                          title={`Delete ${preset.name}`}
                          aria-label={`Delete preset ${preset.name}`}
                          onClick={() => handleDeletePreset(preset.id)}
                        >
                          <IconClose size={10} />
                        </button>
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="swatch-add"
                  title="Save current colors as preset"
                  aria-label="Save current colors as preset"
                  onClick={handleSavePreset}
                >
                  <IconPlus size={13} />
                </button>
              </div>
            </section>

            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Colors</span>
              </div>
              <div className={`grouped-box ${colorsLockedByAlbum ? "is-dimmed" : ""}`}>
                <div className="grouped-row">
                  <span className="row-label">Gradient</span>
                  <div className="seg-control">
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

                <div className="grouped-row">
                  <span className="row-label">Primary</span>
                  <div className={`hex-field ${primaryHexInvalid ? "is-invalid" : ""}`}>
                    <input
                      type="color"
                      aria-label="Primary color picker"
                      value={isValidHex(settings.primaryColor) ? settings.primaryColor : lastValidPrimaryRef.current}
                      onChange={(e) =>
                        commit({ ...settings, autoAlbumColors: false, primaryColor: e.target.value })
                      }
                    />
                    <input
                      type="text"
                      aria-label="Primary color hex"
                      aria-invalid={primaryHexInvalid}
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
                      onBlur={() => {
                        if (!isValidHex(settings.primaryColor)) {
                          setSettings((s) => ({ ...s, primaryColor: lastValidPrimaryRef.current }));
                        }
                      }}
                    />
                  </div>
                </div>

                {settings.gradientType === "twoColor" && (
                  <div className="grouped-row">
                    <span className="row-label">Secondary</span>
                    <div className={`hex-field ${secondaryHexInvalid ? "is-invalid" : ""}`}>
                      <input
                        type="color"
                        aria-label="Secondary color picker"
                        value={isValidHex(settings.secondaryColor) ? settings.secondaryColor : lastValidSecondaryRef.current}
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
                        aria-label="Secondary color hex"
                        aria-invalid={secondaryHexInvalid}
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
                        onBlur={() => {
                          if (!isValidHex(settings.secondaryColor)) {
                            setSettings((s) => ({
                              ...s,
                              secondaryColor: lastValidSecondaryRef.current,
                            }));
                          }
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Appearance</span>
              </div>
              <div className="grouped-box">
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
                  label="Glow"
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
                  label="Corners"
                  value={settings.cornerRadius}
                  min={0}
                  max={40}
                  step={1}
                  unit="px"
                  onChange={(v) => patch("cornerRadius", v, true)}
                />
              </div>
            </section>
          </>
        )}

        {activeTab === "displays" && (
          <>
            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Monitors ({monitors.length})</span>
                <button type="button" className="subtle-btn" onClick={refreshMonitors}>
                  Refresh
                </button>
              </div>
              <div className="grouped-box">
                {monitors.map((mon) => {
                  const mult = settings.monitorMultipliers?.[mon.id] ?? 1.0;
                  return (
                    <div key={mon.id} className="grouped-stack">
                      <div className="grouped-row">
                        <div className="row-meta">
                          <span className="row-label">{mon.name}</span>
                          <span className="row-sub">
                            {mon.width} × {mon.height} · {Math.round(mon.scaleFactor * 100)}%
                          </span>
                        </div>
                        <label className="switch">
                          <input
                            type="checkbox"
                            aria-label={`Enable glow on ${mon.name}`}
                            checked={mon.enabled}
                            onChange={(e) => handleMonitorToggle(mon.id, e.target.checked)}
                          />
                          <span className="switch-track" />
                        </label>
                      </div>
                      {mon.enabled && (
                        <div className="grouped-subrow">
                          <span className="row-sub">Brightness</span>
                          <input
                            type="range"
                            aria-label={`${mon.name} brightness`}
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

            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Geometry</span>
              </div>
              <div className="grouped-box">
                <div className="grouped-row">
                  <span className="row-label">Active Edges</span>
                  <div className="seg-control">
                    {(["top", "right", "bottom", "left"] as (keyof EdgeFlags)[]).map((edge) => (
                      <button
                        key={edge}
                        type="button"
                        aria-pressed={edges[edge]}
                        className={edges[edge] ? "active" : ""}
                        onClick={() => toggleEdge(edge)}
                      >
                        {edge[0].toUpperCase() + edge.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grouped-row">
                  <div className="row-meta">
                    <span className="row-label">Taskbar-aware bottom edge</span>
                    <span className="row-sub">Inset glow above the Windows taskbar</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      aria-label="Taskbar-aware bottom edge"
                      checked={settings.taskbarInset}
                      onChange={(e) => patch("taskbarInset", e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                </div>
              </div>
            </section>
          </>
        )}

        {activeTab === "system" && (
          <>
            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Behavior</span>
              </div>
              <div className="grouped-box">
                <div className="grouped-row">
                  <div className="row-meta">
                    <span className="row-label">Pause in fullscreen</span>
                    <span className="row-sub">Auto-hide glow during fullscreen games &amp; videos</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      aria-label="Pause in fullscreen"
                      checked={settings.pauseOnFullscreen}
                      onChange={(e) => patch("pauseOnFullscreen", e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                </div>

                <div className="grouped-row">
                  <div className="row-meta">
                    <span className="row-label">Keep screen awake</span>
                    <span className="row-sub">Prevent display sleep while music is playing</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      aria-label="Keep screen awake"
                      checked={settings.keepScreenAwake}
                      onChange={(e) => patch("keepScreenAwake", e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                </div>

                <div className="grouped-row">
                  <div className="row-meta">
                    <span className="row-label">Launch at startup</span>
                    <span className="row-sub">Start Bezel minimized in the system tray</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      aria-label="Launch at startup"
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
              </div>
            </section>

            <section className="section-block">
              <div className="section-head">
                <span className="section-title">Shortcuts</span>
              </div>
              <div className="grouped-box">
                <div className="grouped-row">
                  <span className="row-label">Toggle glow</span>
                  <kbd className="kbd">Ctrl+Alt+G</kbd>
                </div>
                <div className="grouped-row">
                  <span className="row-label">Mini player</span>
                  <kbd className="kbd">Ctrl+Alt+P</kbd>
                </div>
              </div>
            </section>

            <section className="section-block">
              <div className="grouped-box">
                <div className="grouped-row">
                  <div className="row-meta">
                    <span className="row-label">Reset defaults</span>
                    <span className="row-sub">Restore all Bezel settings to factory values</span>
                  </div>
                  {confirmReset ? (
                    <div className="confirm-actions">
                      <button
                        type="button"
                        className="subtle-btn"
                        onClick={() => setConfirmReset(false)}
                      >
                        Cancel
                      </button>
                      <button type="button" className="danger-btn" onClick={handleReset}>
                        Confirm
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() => setConfirmReset(true)}
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </section>
          </>
        )}
      </main>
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
    <label className="grouped-slider">
      <span className="row-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      <span className="slider-val">
        {Number.isInteger(step) ? value : value.toFixed(1)}
        {unit}
      </span>
    </label>
  );
}
