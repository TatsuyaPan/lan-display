const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("runtime", {
  allowControl: (id, requireCode) => ipcRenderer.invoke("runtime:allow-control", id, requireCode),
  devices: (refresh) => ipcRenderer.invoke("runtime:devices", refresh),
  connect: (url) => ipcRenderer.invoke("runtime:connect", url),
  status: () => ipcRenderer.invoke("runtime:status"),
  setPort: (port) => ipcRenderer.invoke("runtime:set-port", port),
  openSite: (url, share, requireCode) => ipcRenderer.invoke("runtime:open-site", url, share, requireCode),
  importFile: () => ipcRenderer.invoke("runtime:import", true),
  importFolder: () => ipcRenderer.invoke("runtime:import"),
  selectEntry: (entry) => ipcRenderer.invoke("runtime:select-entry", entry),
  open: () => ipcRenderer.invoke("runtime:open"),
  stop: () => ipcRenderer.invoke("runtime:stop"),
  reload: () => ipcRenderer.invoke("runtime:reload"),
  fullscreen: () => ipcRenderer.invoke("runtime:fullscreen"),
  copy: (text) => ipcRenderer.invoke("runtime:copy", text),
  refresh: () => ipcRenderer.invoke("runtime:refresh"),
  onStatus: (callback) =>
    ipcRenderer.on("runtime:status", (_event, data) => callback(data)),
  checkRelease: () => ipcRenderer.invoke("runtime:check-release"),
  openRelease: () => ipcRenderer.invoke("runtime:open-release"),
  quit: () => ipcRenderer.invoke("runtime:quit"),
});
