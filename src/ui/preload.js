'use strict';
// Bridge for Theo's windows (Music, Ask Theo). Pages can only call the "theo" channel; no Node access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theo', {
  invoke: (channel, payload) => ipcRenderer.invoke('theo', channel, payload),
});
