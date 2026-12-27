# Bezel (`bezel`)

## What This Is

Bezel (`com.aadit.bezel`, v0.1.0) is a Windows-first desktop ambient screen-edge glow overlay and synchronized lyrics mini-player built with **Tauri v2**, **React 19 + TypeScript**, and **Rust (Edition 2024)**. It captures live system media sessions and WASAPI loopback audio FFT bands to drive a click-through WebGL2 Oklab edge-glow overlay across selected monitors alongside an interactive Mini Player with styled album art and synced lyrics.

## Core Value

- **Click-Through Multi-Monitor Edge Glow (`OverlayView.tsx`, `monitors.rs`)**: Transparent, non-activating (`WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`) per-monitor overlay windows rendering WebGL2 (`#version 300 es`) Oklab-interpolated edge gradients with `musicSync`, `ambient`, `cyclic`, `breathe`, and `static` modes, customizable thickness, glow, opacity, speed, and corner radius.
- **Real-Time Audio & Windows SMTC Sync (`audio.rs`, `media.rs`)**:
  - Windows WASAPI loopback audio capture (`IMMDeviceEnumerator` / `IAudioCaptureClient`) with `rustfft` (2048-point FFT) emitting `energy`, `bass`, `mid`, `high`, and `pulse` beat payloads.
  - Windows Media Control (`Windows.Media.Control`) watcher extracting track metadata, playback state/position ticks, album cover data URLs, and adaptive primary/secondary palette colors (`autoAlbumColors`).
- **Interactive Mini Player & Synced Lyrics (`PlayerView.tsx`, `StyledCoverCanvas.tsx`, `lyrics.rs`)**: Expandable/fullscreen Mini Player featuring transport & seek controls, 5 cover art render styles (`original`, `halftone`, `matrix`, `poster`, `crossweave`), and cached synced lyrics (`LyricsCache` with word/line timing and configurable `lyricsOffsetMs` in `constellation`, `classic`, `typewriter`, and `subtitle` display modes).
- **OS & Tray Integration (`tray.rs`, `system.rs`, `lib.rs`)**: System tray menu (`Toggle Glow`, `Mini Player`, `Open Settings`, `Quit Bezel`), single-instance enforcement, global hotkeys (`Ctrl+Alt+G` for glow toggle, `Ctrl+Alt+P` for mini player), Windows `Run` registry launch-at-startup toggle, fullscreen pause detection (`SetWinEventHook`), and `SetThreadExecutionState` keep-screen-awake support.

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│              Frontend Views (React 19 + TypeScript + Vite 8)         │
│  • SettingsView.tsx (?view=settings) — presets, sliders, monitors    │
│  • OverlayView.tsx  (?view=overlay)  — WebGL2 Oklab edge glow shader │
│  • PlayerView.tsx   (?view=player)   — mini/fullscreen player+lyrics │
│  • StyledCoverCanvas.tsx             — procedural cover art canvas   │
├──────────────────────────────────────────────────────────────────────┤
│                 Tauri v2 IPC & Event Bus (src-tauri/src/lib.rs)      │
│  • Commands: settings, monitors, media transport/seek, lyrics, tray  │
│  • Events: settings-updated, media-updated, playback-tick, audio-beat│
├──────────────────────────────────────────────────────────────────────┤
│                Native Rust / Win32 Backend (Edition 2024)            │
│  • media.rs    — Windows SMTC session watcher & palette extraction   │
│  • audio.rs    — WASAPI loopback + rustfft 2048-pt beat analyzer     │
│  • lyrics.rs   — LyricLine/LyricWord fetcher & persistent disk cache │
│  • monitors.rs — per-monitor overlay & player window lifecycle       │
│  • system.rs   — WinEventHook fullscreen watcher, awake, Run startup │
│  • settings.rs — AppSettings JSON persistence in app_data_dir        │
│  • tray.rs     — TrayIconBuilder menu & window focus/hide handling   │
└──────────────────────────────────────────────────────────────────────┘
```

### Key Technologies
- **Frontend**: React `19.1.0`, TypeScript `~6.0.3`, Vite `8.0.16`, `@tauri-apps/api` `^2`, `@tauri-apps/plugin-opener` `^2`
- **Backend**: Tauri `2` (`tray-icon`), `tauri-plugin-single-instance`, `tauri-plugin-global-shortcut`, `rustfft` `6`, `ureq` `2`, `image` `0.25`, `serde` / `serde_json`, `windows` `0.62` / `windows-core` `0.62`

## Version Control Note
- Initialized locally on `2026-12-27` (`D:\bs\anti\bezel`); `.git` repository has not been initialized yet (`.gitignore` is present).
