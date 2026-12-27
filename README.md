# Inkboard

A desktop whiteboard for **Windows, macOS and Linux** with a hand-drawn look. It is built on the
open-source [Excalidraw](https://github.com/excalidraw/excalidraw) editor component (MIT license),
so drawing, shapes, arrows, text, images, libraries, keyboard shortcuts and export all work the same
way they do in Excalidraw. Electron supplies the desktop shell.

<p align="center">
  <img src="docs/checkout-flow-animated.svg" alt="Animated diagram of a checkout request flowing from customer through CDN, API gateway and services to data stores" width="100%">
</p>
<p align="center"><sub>An animated diagram made and exported with Inkboard. Open
<a href="examples/checkout-flow.excalidraw"><code>examples/checkout-flow.excalidraw</code></a> in the app and press <b>F5</b> to present it step by step.</sub></p>

## What the desktop app adds
- **Native files:** Open / Save / Save As for `.excalidraw` files (compatible with excalidraw.com) through the system file dialogs.
- **File association:** Double-click a `.excalidraw` file to open it. You can also run `inkboard drawing.excalidraw`.
- **Unsaved-changes guard:** A `•` in the title (or the macOS edited dot) marks unsaved work. You're asked to save before a window closes.
- **Crash-safe autosave:** Untitled drawings are kept and restored the next time you start the app.
- **Export:** PNG (2× resolution) and SVG through native save dialogs, plus Excalidraw's full export dialog.
- **Multiple windows:** File → New Window (Ctrl/Cmd+Shift+N).
- **Works offline:** All fonts are bundled. Dark mode follows the system setting.
- **Animated diagrams:** Build steps, flowing arrows, presenter mode, and animated SVG/video export (see below).
- **GitHub storage:** Open and save drawings in a GitHub repository (see below).
- **Libraries:** "Browse libraries" opens libraries.excalidraw.com in the app, and *Add to Excalidraw* installs the library into Inkboard.

## Animated diagrams
Turn any drawing into an animated technical diagram. Open the **Animate** tab in the sidebar, or use the **Animate** menu.

1. Select shapes or arrows and press **+ Animate**. Each gets a **build step**, and steps appear one after another.
   *Auto-order* numbers everything left-to-right or top-to-bottom in one click.
2. Pick an **entrance** for each item: appear, fade, draw in (the outline is sketched), zoom, slide up or slide in from the left.
   Set its duration and an optional delay within the step.
3. Add ongoing **motion** to show what flows where: **moving dot** (a "data packet" travelling along an arrow),
   **flowing dashes** (marching ants along a line), or **pulse** (for highlighting a component).
4. Step numbers show on the canvas while the panel is open. Reorder steps with ↑/↓, or click a step to select its shapes.

**Play it:** **Present** (F5) goes full screen and reveals one step per click, → or Space (← goes back, P autoplays,
Esc exits). **Preview** plays the looping version exactly as it will be exported.

**Share it:**
- **Animated SVG:** a single self-playing, looping file using pure CSS animation (no scripts), so it plays in
  browsers, documentation sites and GitHub READMEs (`![diagram](diagram-animated.svg)`).
- **Video (WebM):** for slides, chat and screen recordings. Rendered frame by frame with exact timing, at 2× resolution.

Animation settings are stored in the `.excalidraw` file (in each element's `customData`), so they're kept when you save
locally or to GitHub. Text inside a box or on an arrow animates with its container. Shapes without a step are always visible.

## Store drawings on GitHub
Keep drawings online in a GitHub repository, so they're backed up, versioned and available on any computer.

1. Create a repository for your drawings (make it private to keep them private).
2. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)
   with access to that repository and **Contents: Read and write** permission.
3. In Inkboard open **GitHub → GitHub Settings…**. Enter the owner, repository and token. You can paste
   the repository URL into *Owner*. Branch and folder are optional.

Then use the **GitHub** menu (also in the main ☰ menu):

| Action | Shortcut | What it does |
|---|---|---|
| Open from GitHub… | Ctrl/Cmd+Alt+O | Browse and search the `.excalidraw` files in the repository folder, including sub-folders |
| Save to GitHub | Ctrl/Cmd+Alt+S | Commits the drawing. A drawing opened from GitHub also saves back there with Ctrl/Cmd+S |
| Save to GitHub As… | | Saves under a new name. Use `/` for sub-folders, e.g. `projects/roadmap` |
| Reload from GitHub | | Loads the latest version, e.g. after editing on another computer |
| Copy GitHub Link / View on GitHub | | The file's page on github.com |

- Each save is a commit, so every earlier version stays in the repository history.
- If the file changed on GitHub since you opened it, you're asked before anything is overwritten.
- Files are standard `.excalidraw` JSON and also open in excalidraw.com.
- The token stays in the desktop part of the app and is encrypted with the system keychain (Keychain,
  Windows DPAPI, or libsecret/KWallet on Linux). It is only sent to GitHub. On Linux systems with no
  keyring it can only be stored unencrypted, and the settings dialog warns you.
- For GitHub Enterprise, start the app with `INKBOARD_GITHUB_API=https://your-host/api/v3`.

## Icons
Open the **Icons** tab in the library sidebar (or *Main menu → Insert icon…*, or *File → Insert Icon…*):
- Search 2,500+ built-in [Lucide](https://lucide.dev) icons (ISC license).
- **Click** an icon to insert it in the middle of the view, or **drag** it to a spot on the canvas.
- Press **+** on an icon to save it to your Excalidraw library. *Add N to library* saves every search result at once (up to 100).
- **Import SVG icons…** (or drop `.svg` files onto the panel) adds your own icons under *My icons*.
- Pick a size (S/M/L) and choose between crisp lines and Excalidraw's *Hand-drawn* style. Icons use the current stroke colour.

Icons are inserted as real Excalidraw shapes (grouped lines and ellipses), not pictures. You can
recolour, resize, ungroup and edit them, and they work in shared library files. Filled SVG artwork
is approximated: holes are painted with the canvas background colour.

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

### Releases (automatic)
Releases are published by GitHub Actions. When `main` receives a version in `package.json` that has
no release yet, the *Build installers* workflow builds Windows, macOS and Linux installers, creates
the `vX.Y.Z` tag and publishes a GitHub Release with every installer attached and generated release notes.
Other pushes to `main` only run a quick check.

```bash
npm run release:patch   # 1.2.0 → 1.2.1  (or release:minor / release:major)
git push origin main    # publishes the release, about 15 minutes later
```

The release script needs a clean working tree. It bumps `package.json` and `package-lock.json` and commits
"Release vX.Y.Z". You can also bump the version by hand, use *Actions → Build installers → Run workflow*
(optionally with a version), or push a `v*` tag.

### Code signing
The builds are unsigned. Windows SmartScreen will show "More info → Run anyway". On macOS,
right-click the app → Open the first time (or run `xattr -cr /Applications/Inkboard.app`). To sign,
set electron-builder's `CSC_LINK` / `CSC_KEY_PASSWORD` (and Apple notarization variables) as CI secrets.

