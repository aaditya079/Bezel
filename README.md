# Bezel

Ambient screen rim lighting, real-time audio beat sync, and synchronized lyrics overlay for Windows.

## Features

- **3-Band WASAPI Beat Sync** — Real-time Windows loopback audio capture analyzing bass, mid, and treble energy to drive edge glow intensity and pulse dynamics.
- **Oklab + IGN WebGL2 Edge Glow** — Perceptually uniform Oklab color blending and Interleaved Gradient Noise (IGN) dithering rendered in WebGL2 for smooth, banding-free screen rim lighting.
- **Multi-Monitor & Taskbar-Aware Edges** — Per-monitor enable toggles and brightness controls, individual edge selection (`Top`, `Right`, `Bottom`, `Left`), and taskbar-aware bottom edge positioning.
- **GSMTC Album Art Sync + iTunes Fallback** — Automatically extracts active media metadata and cover art via Windows Global System Media Transport Controls (GSMTC), with iTunes Search API fallback for missing artwork.
- **Mini Player & Synchronized Lyrics** — Compact floating player with album art, transport controls, seekbar, and four lyric display modes: `Constellation`, `Classic`, `Typewriter`, and `Subtitle`.
- **Global Shortcuts & System Integration** — System tray controls, fullscreen app detection, wake-lock support, launch-at-startup option, and global hotkeys:
  - `Ctrl+Alt+G` — Toggle edge glow
  - `Ctrl+Alt+P` — Toggle Mini Player

## Tech Stack

- **Desktop Shell & Backend:** [Tauri v2](https://v2.tauri.app/) + Rust (`windows` crate for WASAPI, GSMTC, monitor enumeration, and system hooks)
- **Frontend:** React 19 + TypeScript + Vite
- **Graphics:** WebGL2 custom shaders (Oklab interpolation + IGN dithering)

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://www.rust-lang.org/tools/install) (stable MSVC toolchain)
- Windows 10 / 11 (WebView2 + WASAPI + GSMTC)

### Development

```bash
npm install
npm run tauri dev
```

### Production Build

```bash
npm run tauri build
```
