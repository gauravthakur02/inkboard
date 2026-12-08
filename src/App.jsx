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

  const loadScene = useCallback(
    async ({ filePath, contents }) => {
      try {
        const scene = await sceneFromText(contents);
        filePathRef.current = filePath;
        api.updateScene({
          elements: scene.elements,
          appState: { ...scene.appState, theme: api.getAppState().theme },
          captureUpdate: "IMMEDIATELY",
        });
        if (scene.files) api.addFiles(Object.values(scene.files));
        api.history.clear();
        api.scrollToContent(undefined, { fitToContent: true });
        markSaved();
      } catch (err) {
        api.setToast({ message: `Could not open file: ${err.message}`, closable: true });
      }
    },
    [api, markSaved],
  );

  const serialize = useCallback(
    () => serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local"),
    [api],
  );

  const save = useCallback(
    async (saveAs = false) => {
      if (!api || !desktop) return false;
      const target = await desktop.saveFile(saveAs ? null : filePathRef.current, serialize());
      if (!target) return false;
      filePathRef.current = target;
      markSaved();
      localStorage.removeItem(AUTOSAVE_KEY);
      api.setToast({ message: "Saved", duration: 1500 });
      return true;
    },
    [api, serialize, markSaved],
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
      const name = baseName(filePathRef.current);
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
        case "help": return api.updateScene({ appState: { openDialog: { name: "help" } } });
        case "toggle-theme":
          return api.updateScene({ appState: { theme: api.getAppState().theme === THEME.DARK ? THEME.LIGHT : THEME.DARK } });
        case "install-library":
          // Hand the "#addLibrary=..." hash to useHandleLibrary, which imports it.
          window.location.hash = payload;
          return;
      }
    });
  }, [api, openFile, loadScene, save, exportImage, openIcons]);

  // ---- Change tracking: dirty flag + crash-safe autosave for untitled drawings ----
  const onChange = useCallback(
    (elements) => {
      if (savedVersionRef.current === null) return;
      const dirty = hashElementsVersion(elements) !== savedVersionRef.current;
      if (dirty !== dirtyRef.current) {
        dirtyRef.current = dirty;
        desktop?.setState({ dirty });
      }
      if (!dirty || filePathRef.current) return;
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

  return (
    <Excalidraw
      excalidrawAPI={setApi}
      initialData={initialData}
      onChange={onChange}
      name={baseName(filePathRef.current)}
      libraryReturnUrl="https://inkboard.app/library"
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, saveAsImage: true, export: false } }}
    >
      <DefaultSidebar>
        <DefaultSidebar.TabTriggers>
          <Sidebar.TabTrigger tab="icons" title="Icons">Icons</Sidebar.TabTrigger>
        </DefaultSidebar.TabTriggers>
        <Sidebar.Tab tab="icons" className="ib-icons-tab">
          {api && <IconsPanel api={api} />}
        </Sidebar.Tab>
      </DefaultSidebar>
      <MainMenu>
        <MainMenu.Item onSelect={openFile} shortcut="Ctrl+O">Open…</MainMenu.Item>
        <MainMenu.Item onSelect={() => save(false)} shortcut="Ctrl+S">Save</MainMenu.Item>
        <MainMenu.Item onSelect={() => save(true)} shortcut="Ctrl+Shift+S">Save as…</MainMenu.Item>
        <MainMenu.DefaultItems.SaveAsImage />
        <MainMenu.Item onSelect={openIcons}>Insert icon…</MainMenu.Item>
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
          <WelcomeScreen.Center.Logo>Inkboard</WelcomeScreen.Center.Logo>
          <WelcomeScreen.Center.Heading>Your drawings are saved as files on this computer.</WelcomeScreen.Center.Heading>
          <WelcomeScreen.Center.Menu>
            <WelcomeScreen.Center.MenuItem onSelect={openFile} shortcut="Ctrl+O">Open a drawing…</WelcomeScreen.Center.MenuItem>
            <WelcomeScreen.Center.MenuItemHelp />
          </WelcomeScreen.Center.Menu>
        </WelcomeScreen.Center>
      </WelcomeScreen>
    </Excalidraw>
  );
}
