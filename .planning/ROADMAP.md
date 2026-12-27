# Roadmap: Bezel (`bezel`)

## Overview

Initial build-out of Bezel from Tauri v2 + React scaffold into a multi-monitor ambient edge-glow overlay and synced-lyrics mini player on Windows.

---

### Phase 1: Core Tauri v2 Shell, Settings & Multi-Monitor Click-Through Overlay (Active)
- [x] **CORE-01**: Configure Tauri v2 app (`Bezel`, `com.aadit.bezel`), CSP, capabilities, single-instance plugin, global shortcuts (`Ctrl+Alt+G`, `Ctrl+Alt+P`), and tray icon (`src-tauri/src/lib.rs`, `tray.rs`, `settings.rs`).
- [x] **CORE-02**: Implement per-monitor WebView overlay creation/sync and Win32 `WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` click-through styling (`src-tauri/src/monitors.rs`).
- [x] **CORE-03**: Build WebGL2 (`#version 300 es`) Oklab edge-glow shader supporting `musicSync`, `ambient`, `cyclic`, `breathe`, and `static` modes (`src/components/OverlayView.tsx`).
- [x] **CORE-04**: Build `SettingsView.tsx` with color presets, manual/auto album color options, sliders, monitor toggles, and startup/fullscreen/keep-awake settings.

---

### Phase 2: Windows Media Session, WASAPI Audio FFT & Synced Lyrics Mini Player (Active)
- [x] **MEDIA-01**: Integrate Windows SMTC session watcher, transport/seek commands, thumbnail data URLs, and album-art color extraction (`src-tauri/src/media.rs`).
- [x] **AUDIO-01**: Implement WASAPI shared-mode loopback capture + 2048-point `rustfft` analyzer emitting `AudioBeatPayload` events (`src-tauri/src/audio.rs`).
- [x] **LYRICS-01**: Implement synced lyrics fetcher/cache with word & line timing (`src-tauri/src/lyrics.rs`) and `PlayerView.tsx` display modes (`constellation`, `classic`, `typewriter`, `subtitle`) + `StyledCoverCanvas.tsx`.
- [ ] **SYNC-01**: Verify end-to-end audio/media/monitor/lyrics changes currently in active development and initialize Git repository (`git init`) with an initial baseline commit.

---

### Phase 3: Polish, Packaging & Release Readiness (Planned)
- [ ] **QA-01**: Run `npm run build` (`tsc && vite build`) and `cargo check` / `cargo clippy` across `src-tauri` to ensure zero warnings or type errors.
- [ ] **PKG-01**: Update `README.md` with Bezel architecture, hotkeys, and build instructions, and validate Tauri bundle (`msi`/`nsis`) packaging.
