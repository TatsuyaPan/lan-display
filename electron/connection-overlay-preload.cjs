const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("connectionInfo", {
  onStats: (callback) =>
    ipcRenderer.on("connection:stats", (_event, value) => callback(value)),
});
