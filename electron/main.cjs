const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { registerGitHubIpc } = require("./github.cjs");

const isMac = process.platform === "darwin";
const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const FILE_EXT = "excalidraw";
const LIBRARY_RETURN_HOST = "inkboard.app";

/**
 * Per-window state keyed by webContents id:
 * { filePath, remote: { repo, path } | null, dirty, forceClose }
 * A drawing comes either from a local file (filePath) or from GitHub (remote).
 */
const windowState = new Map();
/** Files requested before the app was ready (macOS open-file / argv). */
const pendingFiles = [];

function fileFromArgv(argv) {
  return argv
    .slice(app.isPackaged ? 1 : 2)
    .find((a) => !a.startsWith("-") && a.toLowerCase().endsWith(`.${FILE_EXT}`));
}

function docName(st) {
  if (st.remote) return `${path.posix.basename(st.remote.path)} (GitHub: ${st.remote.repo})`;
  return st.filePath ? path.basename(st.filePath) : "Untitled";
}

function updateTitle(win) {
  const st = windowState.get(win.webContents.id);
  if (!st) return;
  win.setTitle(`${st.dirty && !isMac ? "• " : ""}${docName(st)} — Inkboard`);
  if (isMac) {
    win.setDocumentEdited(st.dirty);
    win.setRepresentedFilename(st.filePath || "");
  }
}

function createWindow(filePath = null) {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 640,
    minHeight: 480,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121212" : "#ffffff",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  const id = win.webContents.id;
  windowState.set(id, { filePath, remote: null, dirty: false, forceClose: false });
  updateTitle(win);

  win.once("ready-to-show", () => win.show());
  // Keep our "file — Inkboard" title instead of the page's <title>.
  win.on("page-title-updated", (e) => e.preventDefault());

  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));

  // Links in drawings open in the system browser; the library browser opens in-app
  // so that "Add to Inkboard" can hand the library back to this window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://libraries.excalidraw.com")) {
      openLibraryBrowser(win, url);
    } else if (/^https?:|^mailto:/.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url !== win.webContents.getURL() && !(DEV_URL && url.startsWith(DEV_URL))) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  win.on("close", async (e) => {
    const st = windowState.get(id);
    if (!st || !st.dirty || st.forceClose) return;
    e.preventDefault();
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Save", "Don't Save", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      message: `Do you want to save the changes to ${docName(st)}?`,
      detail: "Your changes will be lost if you don't save them.",
    });
    if (response === 0) win.webContents.send("menu", "save-and-close");
    else if (response === 1) {
      st.forceClose = true;
      win.close();
    }
  });
  win.on("closed", () => windowState.delete(id));
  return win;
}

function openLibraryBrowser(parent, url) {
  const child = new BrowserWindow({
    parent,
    width: 1200,
    height: 800,
    title: "Browse libraries",
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const intercept = (e, target) => {
    let u;
    try { u = new URL(target); } catch { return; }
    if (u.hostname === LIBRARY_RETURN_HOST) {
      e.preventDefault();
      child.close();
      parent.webContents.send("menu", "install-library", u.hash);
      parent.focus();
    }
  };
  child.webContents.on("will-navigate", intercept);
  child.webContents.on("will-redirect", intercept);
  child.webContents.setWindowOpenHandler(({ url: u }) => {
    shell.openExternal(u);
    return { action: "deny" };
  });
  child.setMenuBarVisibility(false);
  child.loadURL(url);
}

async function openFileInWindow(filePath, targetWin) {
  const target = targetWin || BrowserWindow.getFocusedWindow();
  const st = target && windowState.get(target.webContents.id);
  // Reuse the current window if it's an untouched untitled canvas; otherwise open a new one.
  if (target && st && !st.filePath && !st.remote && !st.dirty) {
    st.filePath = filePath;
    updateTitle(target);
    target.webContents.send("menu", "load-file", await readScene(filePath));
  } else {
    createWindow(filePath);
  }
  app.addRecentDocument(filePath);
}

async function readScene(filePath) {
  return { filePath, contents: await fs.readFile(filePath, "utf8") };
}

async function showOpenDialog(win) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [
      { name: "Excalidraw drawing", extensions: [FILE_EXT, "json"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  return canceled ? null : filePaths[0];
}

// ---------- IPC ----------

ipcMain.handle("get-initial-file", async (e) => {
  const st = windowState.get(e.sender.id);
  if (!st?.filePath) return null;
  try {
    return await readScene(st.filePath);
  } catch (err) {
    dialog.showErrorBox("Could not open file", String(err.message || err));
    st.filePath = null;
    updateTitle(BrowserWindow.fromWebContents(e.sender));
    return null;
  }
});

ipcMain.handle("open-file", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const filePath = await showOpenDialog(win);
  if (!filePath) return null;
  const st = windowState.get(e.sender.id);
  st.filePath = filePath;
  st.remote = null;
  updateTitle(win);
  app.addRecentDocument(filePath);
  return readScene(filePath);
});

ipcMain.handle("save-file", async (e, { filePath, contents }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  let target = filePath;
  if (!target) {
    const st = windowState.get(e.sender.id);
    const { canceled, filePath: chosen } = await dialog.showSaveDialog(win, {
      defaultPath: st?.filePath || `Untitled.${FILE_EXT}`,
      filters: [{ name: "Excalidraw drawing", extensions: [FILE_EXT] }],
    });
    if (canceled || !chosen) return null;
    target = chosen;
  }
  await fs.writeFile(target, contents, "utf8");
  const st = windowState.get(e.sender.id);
  st.filePath = target;
  st.remote = null;
  st.dirty = false;
  updateTitle(win);
  app.addRecentDocument(target);
  return target;
});

ipcMain.handle("export-image", async (e, { defaultName, ext, data }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: `${defaultName}.${ext}`,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (canceled || !filePath) return null;
  await fs.writeFile(filePath, typeof data === "string" ? data : Buffer.from(data));
  return filePath;
});

ipcMain.on("set-state", (e, { dirty }) => {
  const st = windowState.get(e.sender.id);
  if (!st || st.dirty === dirty) return;
  st.dirty = dirty;
  updateTitle(BrowserWindow.fromWebContents(e.sender));
});

// A drawing was opened from / saved to GitHub: it is now the window's document.
registerGitHubIpc(ipcMain, (sender, doc) => {
  const st = windowState.get(sender.id);
  if (!st) return;
  st.filePath = null;
  st.remote = { repo: doc.repo, path: doc.path };
  const win = BrowserWindow.fromWebContents(sender);
  if (win) {
    updateTitle(win);
    if (isMac) win.setRepresentedFilename("");
  }
});

ipcMain.on("close-window", (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const st = windowState.get(e.sender.id);
  if (st) st.forceClose = true;
  win?.close();
});

// ---------- Menu ----------

function send(action) {
  return () => BrowserWindow.getFocusedWindow()?.webContents.send("menu", action);
}

function buildMenu() {
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        { label: "New Window", accelerator: "CmdOrCtrl+Shift+N", click: () => createWindow() },
        { label: "Open…", accelerator: "CmdOrCtrl+O", click: send("open") },
        ...(isMac ? [{ role: "recentDocuments", submenu: [{ role: "clearRecentDocuments" }] }] : []),
        { type: "separator" },
        { label: "Save", accelerator: "CmdOrCtrl+S", click: send("save") },
        { label: "Save As…", accelerator: "CmdOrCtrl+Shift+S", click: send("save-as") },
        { type: "separator" },
        { label: "Insert Icon…", click: send("insert-icon") },
        { type: "separator" },
        { label: "Export as PNG…", click: send("export-png") },
        { label: "Export as SVG…", click: send("export-svg") },
        { label: "Export Image (options)…", click: send("export-dialog") },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Animate",
      submenu: [
        { label: "Animate Panel", click: send("anim-panel") },
        { label: "Present", accelerator: "F5", click: send("anim-present") },
        { label: "Preview Loop", click: send("anim-preview") },
        { type: "separator" },
        { label: "Export Animated SVG…", click: send("anim-export-svg") },
        { label: "Export Video (WebM)…", click: send("anim-export-video") },
      ],
    },
    {
      label: "GitHub",
      submenu: [
        { label: "Open from GitHub…", accelerator: "CmdOrCtrl+Alt+O", click: send("gh-open") },
        { label: "Save to GitHub", accelerator: "CmdOrCtrl+Alt+S", click: send("gh-save") },
        { label: "Save to GitHub As…", click: send("gh-save-as") },
        { label: "Reload from GitHub", click: send("gh-reload") },
        { type: "separator" },
        { label: "Copy GitHub Link", click: send("gh-copy-link") },
        { label: "View on GitHub", click: send("gh-view") },
        { type: "separator" },
        { label: "GitHub Settings…", click: send("gh-settings") },
      ],
    },
    {
      label: "Edit",
      submenu: [
        // Undo/redo/clipboard are handled by the canvas itself.
        { role: "cut" }, { role: "copy" }, { role: "paste" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Toggle Dark Mode   (Alt+Shift+D)", click: send("toggle-theme") },
        { type: "separator" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Keyboard Shortcuts   (?)", click: send("help") },
        {
          label: "About the Excalidraw editor (open source)",
          click: () => shell.openExternal("https://github.com/excalidraw/excalidraw"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- App lifecycle ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const file = fileFromArgv(argv);
    if (file) openFileInWindow(path.resolve(file));
    else {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
      else createWindow();
    }
  });

  // macOS: double-clicking a .excalidraw file in Finder.
  app.on("open-file", (e, filePath) => {
    e.preventDefault();
    if (app.isReady()) openFileInWindow(filePath);
    else pendingFiles.push(filePath);
  });

  app.whenReady().then(() => {
    buildMenu();
    const argFile = fileFromArgv(process.argv);
    if (argFile) pendingFiles.push(path.resolve(argFile));
    if (pendingFiles.length) pendingFiles.forEach((f) => createWindow(f));
    else createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });
}
