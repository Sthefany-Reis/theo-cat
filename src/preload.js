'use strict';
// The only bridge between an overlay page and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theoOverlay', {
  onOrigin: cb => ipcRenderer.on('origin', (_e, area) => cb(area)),
  onSheet: cb => ipcRenderer.on('sheet', (_e, sheet) => cb(sheet)),
  onState: cb => ipcRenderer.on('state', (_e, state) => cb(state)),
  onChime: cb => ipcRenderer.on('chime', (_e, kind) => cb(kind)),
  mouse: type => ipcRenderer.send('mouse', type),
});
