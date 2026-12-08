const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  // Ask the main process for the file this window was opened with (if any).
  getInitialFile: () => ipcRenderer.invoke("get-initial-file"),
  openFile: () => ipcRenderer.invoke("open-file"),
  saveFile: (filePath, contents) => ipcRenderer.invoke("save-file", { filePath, contents }),
  exportImage: (defaultName, ext, data) => ipcRenderer.invoke("export-image", { defaultName, ext, data }),
  setState: (state) => ipcRenderer.send("set-state", state),
  closeWindow: () => ipcRenderer.send("close-window"),
  // GitHub storage. Every call resolves to { ok, result } or { ok: false, error }.
  github: {
    getConfig: () => ipcRenderer.invoke("gh:get-config"),
    setConfig: (cfg) => ipcRenderer.invoke("gh:set-config", cfg),
    signOut: () => ipcRenderer.invoke("gh:sign-out"),
    list: () => ipcRenderer.invoke("gh:list"),
    resolvePath: (name) => ipcRenderer.invoke("gh:resolve-path", name),
    read: (path) => ipcRenderer.invoke("gh:read", path),
    write: (args) => ipcRenderer.invoke("gh:write", args),
  },
  onMenu: (cb) => {
    const listener = (_e, action, payload) => cb(action, payload);
    ipcRenderer.on("menu", listener);
    return () => ipcRenderer.removeListener("menu", listener);
  },
});
