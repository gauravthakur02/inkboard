import { useCallback, useEffect, useRef, useState } from "react";
import {
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  DefaultSidebar,
  Sidebar,
  serializeAsJSON,
  loadFromBlob,
  exportToBlob,
  exportToSvg,
  hashElementsVersion,
  useHandleLibrary,
  THEME,
} from "@excalidraw/excalidraw";
import IconsPanel from "./icons/IconsPanel.jsx";
import { GitHubOpen, GitHubSaveAs, GitHubSettings } from "./github/GitHubDialog.jsx";
import AnimatePanel from "./anim/AnimatePanel.jsx";
import Presenter from "./anim/Presenter.jsx";
import { buildAnimatedSvg } from "./anim/buildSvg.js";
import { exportWebM } from "./anim/exportVideo.js";
import { stepsInUse } from "./anim/model.js";

const desktop = window.desktop; // exposed by electron/preload.cjs
const AUTOSAVE_KEY = "inkboard:autosave";
const LIBRARY_KEY = "inkboard:library";

const libraryAdapter = {
  async load() {
    try {
      const raw = localStorage.getItem(LIBRARY_KEY);
      return raw ? { libraryItems: JSON.parse(raw) } : null;
    } catch {
      return null;
    }
  },
  async save({ libraryItems }) {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(libraryItems));
  },
};

const systemTheme = () =>
  window.matchMedia?.("(prefers-color-scheme: dark)").matches ? THEME.DARK : THEME.LIGHT;

async function sceneFromText(text) {
  return loadFromBlob(new Blob([text], { type: "application/json" }), null, null);
}

function baseName(filePath) {
  if (!filePath) return "Untitled";
  return filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
}

export default function App() {
  const [api, setApi] = useState(null);
  const [initialData, setInitialData] = useState(null);
  const filePathRef = useRef(null);
  // Set when the drawing lives on GitHub: { path, sha, htmlUrl, repo }.
  const githubRef = useRef(null);
  const [docName, setDocName] = useState("Untitled");
  // Open GitHub dialog: { kind: "settings" | "open" | "save-as", theme, next? }
  const [ghDialog, setGhDialog] = useState(null);
  // Animation player: { mode: "present" | "preview" }
  const [player, setPlayer] = useState(null);
  const exportingVideo = useRef(false);
  const savedVersionRef = useRef(null);
  const dirtyRef = useRef(false);
  const autosaveTimer = useRef(null);

  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });

  // ---- Initial load: file passed on launch → autosave recovery → blank canvas ----
  useEffect(() => {
    (async () => {
      const theme = systemTheme();
      try {
        const file = desktop ? await desktop.getInitialFile() : null;
        if (file) {
          const scene = await sceneFromText(file.contents);
          filePathRef.current = file.filePath;
          setDocName(baseName(file.filePath));
          savedVersionRef.current = hashElementsVersion(scene.elements);
          setInitialData({ ...scene, appState: { ...scene.appState, theme }, scrollToContent: true });
          return;
        }
        const saved = localStorage.getItem(AUTOSAVE_KEY);
        if (saved) {
          const scene = await sceneFromText(saved);
          setInitialData({ ...scene, appState: { ...scene.appState, theme } });
          // Recovered work is unsaved work.
          savedVersionRef.current = hashElementsVersion([]);
          return;
        }
      } catch (err) {
        console.error(err);
      }
      savedVersionRef.current = hashElementsVersion([]);
      setInitialData({ appState: { theme } });
    })();
  }, []);

  const markSaved = useCallback(() => {
    if (!api) return;
    savedVersionRef.current = hashElementsVersion(api.getSceneElementsIncludingDeleted());
    dirtyRef.current = false;
    desktop?.setState({ dirty: false });
  }, [api]);

  /** Loads a drawing; `remote` is set when it came from GitHub. */
  const loadScene = useCallback(
    async ({ filePath = null, contents }, remote = null) => {
      try {
        const scene = await sceneFromText(contents);
        filePathRef.current = filePath;
        githubRef.current = remote;
        setDocName(baseName(remote ? remote.path : filePath));
        api.updateScene({
          elements: scene.elements,
          appState: { ...scene.appState, theme: api.getAppState().theme },
          captureUpdate: "IMMEDIATELY",
        });
        if (scene.files) api.addFiles(Object.values(scene.files));
        api.history.clear();
        api.scrollToContent(undefined, { fitToContent: true });
        markSaved();
        return true;
      } catch (err) {
        api.setToast({ message: `Could not open file: ${err.message}`, closable: true });
        return false;
      }
    },
    [api, markSaved],
  );

  const serialize = useCallback(
    () => serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local"),
    [api],
  );

  const ghTheme = () => api?.getAppState().theme || "light";

  /**
   * Commits the drawing to GitHub at `path`. `baseSha` is the version the edit started from;
   * if GitHub has a different version, the user decides whether to overwrite it.
   */
  const saveToGitHub = useCallback(
    async (path, baseSha) => {
      const contents = serialize();
      api.setToast({ message: "Saving to GitHub…" });
      let r = await desktop.github.write({ path, contents, sha: baseSha });
      if (r.ok && r.result.conflict) {
        api.setToast(null);
        const msg = baseSha
          ? `"${path}" was changed on GitHub since you opened it.\n\nOverwrite the GitHub version with yours? (The other version stays in the repository history.)`
          : `"${path}" already exists on GitHub.\n\nReplace it? (The old version stays in the repository history.)`;
        if (!window.confirm(msg)) return false;
        api.setToast({ message: "Saving to GitHub…" });
        r = await desktop.github.write({ path, contents, sha: baseSha, overwrite: true });
      }
      if (!r.ok) {
        api.setToast({ message: r.error, closable: true });
        return false;
      }
      githubRef.current = r.result;
      filePathRef.current = null;
      setDocName(baseName(r.result.path));
      markSaved();
      localStorage.removeItem(AUTOSAVE_KEY);
      api.setToast({ message: `Saved to GitHub: ${r.result.repo}/${r.result.path}`, duration: 2500 });
      return true;
    },
    [api, serialize, markSaved],
  );

  const save = useCallback(
    async (saveAs = false) => {
      if (!api || !desktop) return false;
      // A drawing opened from GitHub saves back to GitHub.
      if (!saveAs && githubRef.current) return saveToGitHub(githubRef.current.path, githubRef.current.sha);
      const target = await desktop.saveFile(saveAs ? null : filePathRef.current, serialize());
      if (!target) return false;
      filePathRef.current = target;
      githubRef.current = null;
      setDocName(baseName(target));
      markSaved();
      localStorage.removeItem(AUTOSAVE_KEY);
      api.setToast({ message: "Saved", duration: 1500 });
      return true;
    },
    [api, serialize, markSaved, saveToGitHub],
  );

  const exportImage = useCallback(
    async (type) => {
      if (!api) return;
      const elements = api.getSceneElements();
      if (!elements.length) {
        api.setToast({ message: "Nothing to export — the canvas is empty.", closable: true });
        return;
      }
      const opts = {
        elements,
        appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: api.getAppState().theme === THEME.DARK },
        files: api.getFiles(),
      };
      const name = baseName(githubRef.current?.path || filePathRef.current);
      if (type === "png") {
        const blob = await exportToBlob({ ...opts, mimeType: "image/png", exportPadding: 16, getDimensions: (w, h) => ({ width: w * 2, height: h * 2, scale: 2 }) });
        await desktop.exportImage(name, "png", new Uint8Array(await blob.arrayBuffer()));
      } else {
        const svg = await exportToSvg({ ...opts, exportPadding: 16 });
        await desktop.exportImage(name, "svg", svg.outerHTML);
      }
    },
    [api],
  );

  const openFile = useCallback(async () => {
    if (!desktop) return;
    if (dirtyRef.current && !window.confirm("Discard unsaved changes and open another file?")) return;
    const file = await desktop.openFile();
    if (file) loadScene(file);
  }, [loadScene]);

  const confirmDiscard = () =>
    !dirtyRef.current || window.confirm("Discard unsaved changes to the current drawing?");

  const githubOpen = useCallback(() => {
    if (confirmDiscard()) setGhDialog({ kind: "open", theme: ghTheme() });
  }, [api]);

  const githubSave = useCallback(() => {
    if (githubRef.current) return saveToGitHub(githubRef.current.path, githubRef.current.sha);
    setGhDialog({ kind: "save-as", theme: ghTheme() });
  }, [api, saveToGitHub]);

  const githubSaveAs = useCallback(() => setGhDialog({ kind: "save-as", theme: ghTheme() }), [api]);

  const githubReload = useCallback(async () => {
    const doc = githubRef.current;
    if (!doc) {
      api.setToast({ message: "This drawing isn't from GitHub. Use GitHub → Open from GitHub… instead.", closable: true });
      return;
    }
    if (!confirmDiscard()) return;
    const r = await desktop.github.read(doc.path);
    if (!r.ok) return api.setToast({ message: r.error, closable: true });
    if (await loadScene({ contents: r.result.contents }, r.result)) {
      api.setToast({ message: "Reloaded the latest version from GitHub", duration: 2000 });
    }
  }, [api, loadScene]);

  const githubLink = useCallback(
    async (mode) => {
      const doc = githubRef.current;
      if (!doc) {
        api.setToast({ message: "Save this drawing to GitHub first (GitHub → Save to GitHub).", closable: true });
        return;
      }
      if (mode === "view") {
        window.open(doc.htmlUrl, "_blank");
        return;
      }
      await navigator.clipboard.writeText(doc.htmlUrl);
      api.setToast({ message: "GitHub link copied to the clipboard", duration: 2000 });
    },
    [api],
  );

  // ---- Animation ----
  const openAnimate = useCallback(() => {
    api?.toggleSidebar({ name: "default", tab: "animate", force: true });
  }, [api]);

  const requireAnimation = () => {
    if (stepsInUse(api.getSceneElements()).length) return true;
    openAnimate();
    api.setToast({ message: "Nothing is animated yet. Select shapes and press “+ Animate”.", closable: true });
    return false;
  };

  const animScene = () => ({ elements: api.getSceneElements(), appState: api.getAppState(), files: api.getFiles() });

  const exportAnimatedSvg = useCallback(async () => {
    if (!api || !requireAnimation()) return;
    try {
      const { svg } = await buildAnimatedSvg(animScene(), { mode: "loop", dark: api.getAppState().theme === THEME.DARK });
      const markup = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(svg)}`;
      const saved = await desktop.exportImage(`${docName}-animated`, "svg", markup);
      if (saved) api.setToast({ message: "Animated SVG exported. It plays in browsers, docs and GitHub READMEs.", duration: 3000 });
    } catch (err) {
      api.setToast({ message: `Could not export: ${err.message}`, closable: true });
    }
  }, [api, docName]);

  const exportAnimatedVideo = useCallback(async () => {
    if (!api || exportingVideo.current || !requireAnimation()) return;
    exportingVideo.current = true;
    try {
      const dark = api.getAppState().theme === THEME.DARK;
      const { svg, timeline, width, height } = await buildAnimatedSvg(animScene(), { mode: "loop", dark, padding: 40 });
      let last = -1;
      const bytes = await exportWebM(svg, {
        width, height,
        durationMs: timeline.total,
        background: dark ? "#121212" : api.getAppState().viewBackgroundColor || "#ffffff",
        onProgress: (f) => {
          const p = Math.floor(f * 20) * 5;
          if (p !== last) { last = p; api.setToast({ message: `Rendering video… ${p}%` }); }
        },
      });
      api.setToast(null);
      const saved = await desktop.exportImage(`${docName}-animated`, "webm", bytes);
      if (saved) api.setToast({ message: `Video exported (${(timeline.total / 1000).toFixed(1)} s)`, duration: 3000 });
    } catch (err) {
      api.setToast({ message: `Could not export video: ${err.message}`, closable: true });
    } finally {
      exportingVideo.current = false;
    }
  }, [api, docName]);

  const play = useCallback((mode) => {
    if (!api || !requireAnimation()) return;
    api.setToast(null);
    setPlayer({ mode });
  }, [api]);

  const openIcons = useCallback(() => {
    api?.toggleSidebar({ name: "default", tab: "icons", force: true });
  }, [api]);

  // ---- Native menu actions ----
  useEffect(() => {
    if (!api || !desktop) return;
    return desktop.onMenu(async (action, payload) => {
      switch (action) {
        case "open": return openFile();
        case "load-file": return loadScene(payload);
        case "save": return save(false);
        case "save-as": return save(true);
        case "save-and-close": if (await save(false)) desktop.closeWindow(); return;
        case "export-png": return exportImage("png");
        case "export-svg": return exportImage("svg");
        case "export-dialog": return api.updateScene({ appState: { openDialog: { name: "imageExport" } } });
        case "insert-icon": return openIcons();
        case "anim-panel": return openAnimate();
        case "anim-present": return play("present");
        case "anim-preview": return play("preview");
        case "anim-export-svg": return exportAnimatedSvg();
        case "anim-export-video": return exportAnimatedVideo();
        case "gh-open": return githubOpen();
        case "gh-save": return githubSave();
        case "gh-save-as": return githubSaveAs();
        case "gh-reload": return githubReload();
        case "gh-copy-link": return githubLink("copy");
        case "gh-view": return githubLink("view");
        case "gh-settings": return setGhDialog({ kind: "settings", theme: ghTheme() });
        case "help": return api.updateScene({ appState: { openDialog: { name: "help" } } });
        case "toggle-theme":
          return api.updateScene({ appState: { theme: api.getAppState().theme === THEME.DARK ? THEME.LIGHT : THEME.DARK } });
        case "install-library":
          // Hand the "#addLibrary=..." hash to useHandleLibrary, which imports it.
          window.location.hash = payload;
          return;
      }
    });
  }, [api, openFile, loadScene, save, exportImage, openIcons, githubOpen, githubSave, githubSaveAs, githubReload, githubLink, openAnimate, play, exportAnimatedSvg, exportAnimatedVideo]);

  // ---- Change tracking: dirty flag + crash-safe autosave for untitled drawings ----
  const onChange = useCallback(
    (elements) => {
      if (savedVersionRef.current === null) return;
      const dirty = hashElementsVersion(elements) !== savedVersionRef.current;
      if (dirty !== dirtyRef.current) {
        dirtyRef.current = dirty;
        desktop?.setState({ dirty });
      }
      if (!dirty || filePathRef.current || githubRef.current) return;
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = setTimeout(() => {
        try {
          localStorage.setItem(AUTOSAVE_KEY, serialize());
        } catch {
          /* quota exceeded (large images) — skip autosave */
        }
      }, 500);
    },
    [serialize],
  );

  if (!initialData) return null;

  const closeGh = () => setGhDialog(null);
  const toSettings = () => setGhDialog((d) => ({ kind: "settings", theme: d?.theme || ghTheme(), next: d?.kind }));

  return (
    <>
    <Excalidraw
      excalidrawAPI={setApi}
      initialData={initialData}
      onChange={onChange}
      name={docName}
      libraryReturnUrl="https://inkboard.app/library"
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, saveAsImage: true, export: false } }}
    >
      <DefaultSidebar>
        <DefaultSidebar.TabTriggers>
          <Sidebar.TabTrigger tab="icons" title="Icons">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-label="Icons"><rect x="3" y="3" width="7" height="7" rx="1.5"/><circle cx="17.5" cy="6.5" r="3.5"/><path d="M6.5 14 3 21h7z"/><path d="m14 14 7 7m0-7-7 7"/></svg>
          </Sidebar.TabTrigger>
        </DefaultSidebar.TabTriggers>
        <DefaultSidebar.TabTriggers>
          <Sidebar.TabTrigger tab="animate" title="Animate">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-label="Animate"><circle cx="17" cy="12" r="4"/><path d="M3 8h6M2 12h7M3 16h6"/></svg>
          </Sidebar.TabTrigger>
        </DefaultSidebar.TabTriggers>
        <Sidebar.Tab tab="icons" className="ib-icons-tab">
          {api && <IconsPanel api={api} />}
        </Sidebar.Tab>
        <Sidebar.Tab tab="animate" className="ib-anim-tab">
          {api && (
            <AnimatePanel
              api={api}
              onPresent={() => play("present")}
              onPreview={() => play("preview")}
              onExportSvg={exportAnimatedSvg}
              onExportVideo={exportAnimatedVideo}
            />
          )}
        </Sidebar.Tab>
      </DefaultSidebar>
      <MainMenu>
        <MainMenu.Item onSelect={openFile} shortcut="Ctrl+O">Open…</MainMenu.Item>
        <MainMenu.Item onSelect={() => save(false)} shortcut="Ctrl+S">Save</MainMenu.Item>
        <MainMenu.Item onSelect={() => save(true)} shortcut="Ctrl+Shift+S">Save as…</MainMenu.Item>
        <MainMenu.Group title="GitHub">
          <MainMenu.Item onSelect={githubOpen} shortcut="Ctrl+Alt+O">Open from GitHub…</MainMenu.Item>
          <MainMenu.Item onSelect={githubSave} shortcut="Ctrl+Alt+S">Save to GitHub</MainMenu.Item>
          <MainMenu.Item onSelect={() => setGhDialog({ kind: "settings", theme: ghTheme() })}>GitHub settings…</MainMenu.Item>
        </MainMenu.Group>
        <MainMenu.Separator />
        <MainMenu.DefaultItems.SaveAsImage />
        <MainMenu.Item onSelect={openIcons}>Insert icon…</MainMenu.Item>
        <MainMenu.Item onSelect={openAnimate}>Animate…</MainMenu.Item>
        <MainMenu.Item onSelect={() => play("present")} shortcut="F5">Present animation</MainMenu.Item>
        <MainMenu.DefaultItems.CommandPalette />
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.Help />
        <MainMenu.DefaultItems.ClearCanvas />
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ToggleTheme />
        <MainMenu.DefaultItems.ChangeCanvasBackground />
      </MainMenu>
      <WelcomeScreen>
        <WelcomeScreen.Hints.MenuHint />
        <WelcomeScreen.Hints.ToolbarHint />
        <WelcomeScreen.Hints.HelpHint />
        <WelcomeScreen.Center>
          <WelcomeScreen.Center.Logo>
            <img src="./logo.svg" alt="" width="56" height="56" style={{ marginRight: 10 }} />
            Inkboard
          </WelcomeScreen.Center.Logo>
          <WelcomeScreen.Center.Heading>Save drawings on this computer or to GitHub.</WelcomeScreen.Center.Heading>
          <WelcomeScreen.Center.Menu>
            <WelcomeScreen.Center.MenuItem onSelect={openFile} shortcut="Ctrl+O">Open a drawing…</WelcomeScreen.Center.MenuItem>
            <WelcomeScreen.Center.MenuItem onSelect={githubOpen} shortcut="Ctrl+Alt+O">Open from GitHub…</WelcomeScreen.Center.MenuItem>
            <WelcomeScreen.Center.MenuItemHelp />
          </WelcomeScreen.Center.Menu>
        </WelcomeScreen.Center>
      </WelcomeScreen>
    </Excalidraw>
    {player && api && <Presenter api={api} mode={player.mode} onClose={() => setPlayer(null)} />}
    {ghDialog?.kind === "settings" && (
      <GitHubSettings
        theme={ghDialog.theme}
        onClose={closeGh}
        // After connecting, continue with what the user was doing.
        onSaved={() => ghDialog.next && setGhDialog({ kind: ghDialog.next, theme: ghDialog.theme })}
      />
    )}
    {ghDialog?.kind === "open" && (
      <GitHubOpen
        theme={ghDialog.theme}
        onClose={closeGh}
        onSettings={toSettings}
        onOpen={async (doc) => {
          if (await loadScene({ contents: doc.contents }, doc)) closeGh();
        }}
      />
    )}
    {ghDialog?.kind === "save-as" && (
      <GitHubSaveAs
        theme={ghDialog.theme}
        defaultName={docName}
        onClose={closeGh}
        onSettings={toSettings}
        onSave={(path) => saveToGitHub(path, githubRef.current?.path === path ? githubRef.current.sha : null)}
      />
    )}
    </>
  );
}
