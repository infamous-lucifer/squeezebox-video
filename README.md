# SqueezeBox

A fast, private, offline video utility for shrinking videos under exact MB limits, trimming clips, and converting formats—entirely on your own device with zero uploads or watermarks.

![SqueezeBox preview](public/og-preview.png)

## Features

- **Compress to exact MB:** Preset limits (`8 MB`, `10 MB · Email`, `16 MB`, `25 MB · Discord`, `50 MB`) or custom slider with resolution capping and two-pass bitrate calculation.
- **Trim with visual timeline:** Dual-handle start/end slider, numeric inputs, playhead capture buttons, and choice of frame-accurate cut or instant stream copy.
- **Convert in one click:** Export universal `MP4`, palette-optimized looping `GIF` (first 20s), `WebM`, or audio-only `MP3`.
- **Real progress & Cancel:** Live `%`, stage label, speed, ETA, and instant job cancellation.
- **Batch queue & preview:** Drop multiple files anywhere on the window to queue them sequentially, and preview finished outputs inline before downloading.
- **Smart warnings:** Alerts before encoding if your target size is larger than the source, if the bitrate would be too tight, or if a GIF exceeds 20s.
- **100% offline UI:** Self-hosted `Fredoka` and `Nunito Sans` `.woff2` fonts, local processing, dark/light themes, keyboard shortcuts (`1`/`2`/`3`, `Space`, `Esc`), and automatic temp-file cleanup.

## Quick Start

### 1. Local Web Mode (zero npm installs)
Requires Node.js 18+ and `ffmpeg`/`ffprobe` on `PATH`.

```bash
npm run web
```
Open `http://127.0.0.1:4173`.

### 2. Desktop App (Electron)
```bash
npm install
npm start
```
When launched as a desktop app, web-only landing sections automatically hide so SqueezeBox opens straight into a focused utility window.

### 3. Build Installers
```bash
npm run dist:linux   # AppImage & .deb
npm run dist:win     # NSIS installer
npm run dist:mac     # .dmg
```

> **GitHub:** [github.com/infamous-lucifer/squeezebox-video](https://github.com/infamous-lucifer/squeezebox-video) · **Demo / Info URL:** [infamous-lucifer.github.io/squeezebox-video](https://infamous-lucifer.github.io/squeezebox-video/)

## Scripts

| Command | Description |
| :--- | :--- |
| `npm run web` | Start the local server at `http://127.0.0.1:4173` |
| `npm start` | Launch the Electron desktop app |
| `npm test` | Run the automated API, asset, and job-engine test suite |
| `npm run generate-assets` | Regenerate all icons, favicons, desktop icons, and `og-preview.png` |
| `npm run dist` | Package desktop installers with `electron-builder` |

## Privacy

All video probing, compression, trimming, and conversion run locally on your machine. No files leave your device, no accounts are required, and temporary files are removed automatically on download, cancellation, expiration, or exit.

## License

[MIT](LICENSE) © 2026 Akshat Singh ([github.com/infamous-lucifer](https://github.com/infamous-lucifer))
