# Inkboard

A desktop whiteboard for **Windows, macOS and Linux** with a hand-drawn look. It is built on the
open-source [Excalidraw](https://github.com/excalidraw/excalidraw) editor component (MIT license),
so drawing, shapes, arrows, text, images, libraries, keyboard shortcuts and export all work the same
way they do in Excalidraw. Electron supplies the desktop shell.

## What the desktop app adds
- **Native files:** Open / Save / Save As for `.excalidraw` files (compatible with excalidraw.com) through the system file dialogs.
- **File association:** Double-click a `.excalidraw` file to open it. You can also run `inkboard drawing.excalidraw`.
- **Unsaved-changes guard:** A `•` in the title (or the macOS edited dot) marks unsaved work. You're asked to save before a window closes.
- **Crash-safe autosave:** Untitled drawings are kept and restored the next time you start the app.
- **Export:** PNG (2× resolution) and SVG through native save dialogs, plus Excalidraw's full export dialog.
- **Multiple windows:** File → New Window (Ctrl/Cmd+Shift+N).
- **Works offline:** All fonts are bundled. Dark mode follows the system setting.
- **Libraries:** "Browse libraries" opens libraries.excalidraw.com in the app, and *Add to Excalidraw* installs the library into Inkboard.

## Develop
```bash
npm install
npm run dev        # Vite + Electron with hot reload
npm start          # production build, run in Electron
```

## Build installers
```bash
npm run dist:linux # AppImage, .deb, .rpm (rpm needs `rpmbuild`)
npm run dist:win   # NSIS installer + portable .exe (x64 & arm64) — build on Windows
npm run dist:mac   # .dmg + .zip (Intel & Apple Silicon) — build on macOS
```
Output goes to `release/`.

**CI:** Push this folder to GitHub and run the *Build installers* workflow, or push a tag such as
`v1.0.0`. It builds on Windows, macOS and Linux runners, and for tags it attaches every installer to a
GitHub Release.

### Code signing
The builds are unsigned. Windows SmartScreen will show "More info → Run anyway". On macOS,
right-click the app → Open the first time (or run `xattr -cr /Applications/Inkboard.app`). To sign,
set electron-builder's `CSC_LINK` / `CSC_KEY_PASSWORD` (and Apple notarization variables) as CI secrets.

Before publishing, set `homepage` in `package.json` to your repository URL.
