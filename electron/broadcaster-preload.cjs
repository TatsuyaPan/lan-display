const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("broadcaster", {
  on: (name, callback) => ipcRenderer.on(name, callback),
  input: (payload, peer) => ipcRenderer.send("runtime:input", payload, peer),
  status: (value) => ipcRenderer.send("capture:status", value),
  stats: (value) => ipcRenderer.send("broadcast:stats", value),
});
