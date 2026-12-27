# Contributing to Bezel

Thanks for your interest in contributing to **Bezel**!

## Prerequisites

- **OS:** Windows 10 or Windows 11 (WebView2, WASAPI, and GSMTC)
- **Node.js:** v18 or newer
- **Rust:** Stable MSVC toolchain via [rustup](https://rustup.rs/)

## Local Development

```bash
git clone https://github.com/aaditya079/Bezel.git
cd Bezel
npm install
npm run tauri dev
```

## Verification

Run both frontend and backend checks before opening a pull request:

```bash
# TypeScript + Vite production build
npm run build

# Rust backend check
cd src-tauri
cargo check
```

## Architecture Overview

- **`src/`** — React 19 + TypeScript frontend:
  - `components/OverlayView.tsx` — WebGL2 Oklab + IGN edge-glow shader overlay
  - `components/PlayerView.tsx` — Floating Mini Player & synchronized lyrics (`Constellation`, `Classic`, `Typewriter`, `Subtitle`)
  - `components/SettingsView.tsx` — Settings window (`Light`, `Displays`, `System` tabs)
  - `types.ts` — Shared TypeScript interfaces matching Rust `serde` payloads
- **`src-tauri/src/`** — Tauri v2 + Rust backend:
  - `audio.rs` — 3-band WASAPI loopback beat detection
  - `media.rs` — GSMTC media session & album art extraction (+ iTunes fallback)
  - `lyrics.rs` — Synchronized lyrics fetching & parsing
  - `monitors.rs` — Multi-monitor enumeration & taskbar-aware geometry
  - `settings.rs` — Persistent configuration & startup registry integration
  - `system.rs` — Fullscreen detection, wake-lock, and system hooks
  - `tray.rs` & `lib.rs` — System tray, global shortcuts (`Ctrl+Alt+G`, `Ctrl+Alt+P`), and Tauri command handlers

## Pull Request Guidelines

- Keep PRs focused and well-scoped; match existing TypeScript and Rust formatting.
- Ensure `npm run build` and `cargo check` pass with zero errors or warnings.
- Keep Tauri `invoke` commands, event names, and `serde` types synchronized between `src/types.ts` and `src-tauri/src/`.
- Describe what changed and how it was tested in your PR description.
